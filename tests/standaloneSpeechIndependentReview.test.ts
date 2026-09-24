import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ListenPipeline } from '../src/main/listen'
import type { MeetingRuntimeCoordinator } from '../src/main/runtime/MeetingRuntimeCoordinator'
import type { UtteranceScope } from '../src/main/runtime/UtteranceScope'

// Production IPC orchestration, coordinator, journal and utterance scopes;
// synthetic speech completion and permission timing, with no device/cloud I/O.
const ports = vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs')
  const { tmpdir } = require('node:os') as typeof import('node:os')
  const { join } = require('node:path') as typeof import('node:path')
  return {
    userData: mkdtempSync(join(tmpdir(), 'standalone-independent-')),
    listen: null as ListenPipeline | null,
    runtime: null as MeetingRuntimeCoordinator | null,
    scope: null as UtteranceScope | null,
    permission: vi.fn(),
    speakStop: vi.fn()
  }
})
vi.mock('electron', () => ({
  app: { getPath: () => ports.userData },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
  shell: {},
  systemPreferences: {
    getMediaAccessStatus: () => 'not-determined',
    askForMediaAccess: () => ports.permission()
  }
}))
vi.mock('../src/main/pipeline/stt', () => import('./helpers/listenSttMock'))
vi.mock('../src/main/pipeline/llm', () => import('./helpers/llmMock'))
vi.mock('../src/main/settings', () => import('./helpers/settingsMock'))
vi.mock('../src/main/pipeline/translate/openai', () => import('./helpers/translatorMock'))
vi.mock('../src/main/pipeline/minutes/LiveMinutesGenerator', () => ({
  LiveMinutesGenerator: class {
    async update() { return { currentIssue: '', points: [], decisions: [], openQuestions: [] } }
  }
}))
vi.mock('../src/main/debugServer', () => ({}))
vi.mock('../src/main/speak', () => ({}))
vi.mock('../src/main/credentials', () => ({}))
vi.mock('../src/main/helperProcesses', () => ({
  getMtLane: () => ({ name: 'local-test', async *translateStream() { yield 'translated' } })
}))
vi.mock('../src/main/speak/audioRoute', () => ({}))
vi.mock('../src/main/audio/diagnostics', () => ({}))
vi.mock('../src/main/language/LanguageBootstrap', () => ({}))
vi.mock('../src/main/language/translationFeatureStart', () => ({}))
vi.mock('../src/main/audio/startRecordingCore', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/main/audio/startRecordingCore')>()
  return {
    startRecordingCore: (input: Parameters<typeof actual.startRecordingCore>[0], deps: Parameters<typeof actual.startRecordingCore>[1]) =>
      actual.startRecordingCore(input, {
        ...deps,
        // Retain the real permission -> prepareMeeting -> Listen ordering;
        // provider selection and tap hardware are outside this boundary review.
        startListen: () => ports.listen!.start({ myLang: 'ja', meetingLang: 'en' }),
        startTap: async () => ({ ok: true, changed: true })
      })
  }
})
vi.mock('../src/main/runtime/compositionState', () => ({
  get meetingRuntime() { return ports.runtime },
  get listen() { return ports.listen },
  speak: {
    stopForMeetingEnd: () => ports.speakStop(),
    disableRecordingPersistence: async () => {},
    phaseNow: () => ports.scope?.canCommit() ? 'translating' : 'idle'
  },
  languageRuntime: { endMeeting: vi.fn() },
  setPrepareFeatureStart: () => {},
  setRefreshSimultaneousGuard: () => {},
  refreshSimultaneousGuard: () => {},
  commercialUiPreviewRun: false,
  languageUiParityRun: false
}))
vi.mock('../src/main/runtime/BillingRuntime', () => ({
  restoreDefaultProcessingMode: async () => {},
  applyPendingProcessingMode: vi.fn(),
  relay: { stopMeeting: async () => {} },
  simultaneousIntent: {},
  boostCloudActive: () => false,
  publishSimultaneousRuntime: () => {}
}))

import { ListenPipeline as Pipeline } from '../src/main/listen'
import { MeetingRuntimeCoordinator as Coordinator } from '../src/main/runtime/MeetingRuntimeCoordinator'
import { createEpochRegistry } from '../src/main/kernel/epoch'
import { admitSpeechUtterance } from '../src/main/speak/utteranceAdmission'
import { admitConsecutiveUtterance, resetThread, startListening, stopListening } from '../src/main/runtime/AudioRuntime'
import { resetListenSttMock } from './helpers/listenSttMock'
import { resetLlmMock } from './helpers/llmMock'
import { resetSettingsMock } from './helpers/settingsMock'
import { resetTranslatorMock } from './helpers/translatorMock'

beforeEach(async () => {
  resetListenSttMock()
  resetLlmMock({ local: false, label: 'synthetic' })
  resetSettingsMock()
  resetTranslatorMock()
  ports.runtime = new Coordinator(createEpochRegistry())
  ports.listen = new Pipeline(() => null)
  ports.scope = null
  ports.permission.mockReset().mockResolvedValue(true)
  ports.speakStop.mockReset().mockImplementation(async () => { ports.scope?.cancel() })
  for (let i = 0; i < 12; i++) await Promise.resolve()
})

afterEach(async () => {
  ports.scope?.cancel()
  await ports.listen?.stop()
})

function beginStandalone() {
  const scope = ports.scope = admitSpeechUtterance(ports.runtime!, 'pending-standalone')!
  expect(scope).not.toBeNull()
  ports.listen!.prepareStandaloneSpeech()
  // Same commit guard used by ConsecutiveRuntime before onSpoken publication.
  return () => {
    if (scope.canCommit()) ports.listen!.addSpeakSegment('old-standalone', '旧発話', 'old speech')
  }
}

it('S60-8 reset cancels a standalone result before clearing its journal', async () => {
  const finishOldSpeech = beginStandalone()
  await resetThread()
  finishOldSpeech()
  expect.soft(ports.scope!.canCommit()).toBe(false)
  expect.soft(ports.listen!.getStore().finalSegments()).toEqual([])
  expect(ports.listen!.currentSessionDir()).toBeNull()
})

it('S60-8 a standalone utterance admitted during meeting permission wait cannot enter the new meeting', async () => {
  let grant!: (value: boolean) => void
  ports.permission.mockImplementation(() => new Promise<boolean>(resolve => { grant = resolve }))
  const starting = startListening()
  await vi.waitFor(() => expect(ports.permission).toHaveBeenCalledOnce())
  const finishOldSpeech = beginStandalone()
  grant(true)
  await starting
  expect(ports.runtime!.currentToken()).not.toBeNull()
  finishOldSpeech()
  expect.soft(ports.scope!.canCommit()).toBe(false)
  expect.soft(ports.listen!.getStore().finalSegments()).toEqual([])
})

it('S60-8 standalone Stop retries a failed route restore after its journal has already closed', async () => {
  beginStandalone()
  ports.speakStop.mockImplementationOnce(async () => {
    ports.scope!.cancel()
    throw new Error('audio_route_restore_unconfirmed')
  })
  await expect(stopListening()).rejects.toThrow('standalone-speech-stop-incomplete')
  expect(ports.listen!.currentSessionDir()).toBeNull()
  expect(admitConsecutiveUtterance('must-not-start-before-retry')).toBeNull()
  await stopListening()
  expect(ports.speakStop).toHaveBeenCalledTimes(2)
})

it('S60-8 production admission stays closed throughout permission and reopens after denial', async () => {
  let deny!: (value: boolean) => void
  ports.permission.mockImplementation(() => new Promise<boolean>(resolve => { deny = resolve }))
  const starting = startListening()
  await vi.waitFor(() => expect(ports.permission).toHaveBeenCalledOnce())
  expect(admitConsecutiveUtterance('while-permission-pending')).toBeNull()
  deny(false)
  await starting
  ports.scope = admitConsecutiveUtterance('after-denial')
  expect(ports.scope?.canCommit()).toBe(true)
})

it('S60-8 production admission stays closed throughout a standalone reset', async () => {
  beginStandalone()
  let finish!: () => void
  ports.speakStop.mockImplementationOnce(() => {
    ports.scope?.cancel()
    return new Promise<void>(resolve => { finish = resolve })
  })
  const resetting = resetThread()
  await vi.waitFor(() => expect(ports.speakStop).toHaveBeenCalledOnce())
  expect(admitConsecutiveUtterance('during-reset')).toBeNull()
  finish()
  await resetting
  ports.scope = admitConsecutiveUtterance('after-reset')
  expect(ports.scope?.canCommit()).toBe(true)
})
