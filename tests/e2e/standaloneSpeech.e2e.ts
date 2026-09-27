import { _electron as electron, expect, test } from '@playwright/test'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import type { AppStatus, TranscriptSegment } from '../../src/shared/types'
import { parseWavPcm16 } from '../../src/shared/wav'
import { resolveVirtualMicName } from '../../src/shared/virtualMic'
import { productionLanguageCatalog } from '../../src/shared/languageCatalog'
import { selectApplicationForProcessingMode } from '../../src/main/language/runtimeCatalog'

interface DebugState {
  status: AppStatus
  speakPhase: string
  ttsAudioBytes: number
  rtAudioBytes: number
  flow: { playedFrames: number; micFramesIn: number; gateFramesOut: number }
  listenFlow: { remote: { ingestFrames: number; sttConsumed: number } }
  segments: TranscriptSegment[]
}

function ttsPlaybackCompleted(value: DebugState, initial: DebugState): boolean {
  return value.speakPhase === 'idle' && value.ttsAudioBytes > initial.ttsAudioBytes &&
    value.segments.some(segment => {
      const outcome = segment.speechOutcome
      return segment.speaker === 'me' && !initial.segments.some(previous => previous.id === segment.id) &&
        outcome !== undefined && outcome.effectKey === segment.id && 'playedFrames' in outcome &&
        Number.isFinite(outcome.playedFrames) && outcome.playedFrames > 0
    })
}

test('S60-8 local TTS acceptance uses its terminal instead of streaming counters', () => {
  const initial: DebugState = { status: {} as AppStatus, speakPhase: 'idle', ttsAudioBytes: 0, rtAudioBytes: 0,
    flow: { playedFrames: 0, micFramesIn: 0, gateFramesOut: 0 }, listenFlow: { remote: { ingestFrames: 0, sttConsumed: 0 } }, segments: [] }
  const completed: TranscriptSegment = { id: 'me-u1', speaker: 'me', lang: 'zh', text: 'synthetic', isFinal: true, startMs: 0,
    speechOutcome: { effectKey: 'me-u1', kind: 'playback-completed', playbackGeneration: 1, playedFrames: 56_604,
      routeProof: 'diagnostics-unavailable' } }
  expect(ttsPlaybackCompleted({ ...initial, ttsAudioBytes: 113_252, segments: [completed] }, initial)).toBe(true)
  expect(ttsPlaybackCompleted({ ...initial, ttsAudioBytes: 113_252 }, initial)).toBe(false)
  expect(ttsPlaybackCompleted({ ...initial, ttsAudioBytes: 113_252, flow: { ...initial.flow, playedFrames: 56_604 } }, initial)).toBe(false)
  expect(ttsPlaybackCompleted({ ...initial, ttsAudioBytes: 113_252, segments: [completed] }, { ...initial, segments: [completed] })).toBe(false)
  expect(ttsPlaybackCompleted({ ...initial, ttsAudioBytes: 113_252, segments: [{ ...completed, id: 'me-u2' }] }, initial)).toBe(false)
  expect(ttsPlaybackCompleted({ ...initial, ttsAudioBytes: 113_252, segments: [{ ...completed,
    speechOutcome: { effectKey: 'me-u1', kind: 'failed', retryable: true, reason: 'adapter-failed' } }] }, initial)).toBe(false)
})

// Run separately after compile, with an idle installed app. Never UI_PARITY:
// this acceptance check exercises the real local STT, translation and TTS lanes.
test('S60-8 standalone rejects unqualified zh→ja, then zh→en emits audio and closes isolated journals', async () => {
  test.setTimeout(240_000)
  const root = process.cwd()
  const profile = realpathSync(mkdtempSync(join(tmpdir(), 'jido-standalone-')))
  const evidence = join(root, 'test-results/standalone-speech', process.env.JIDO_EDITION ?? 'personal')
  mkdirSync(evidence, { recursive: true })
  mkdirSync(join(profile, 'models'))
  const model = process.env.JIDO_STANDALONE_MODEL ?? [
    join(root, 'data/models/ggml-large-v3-turbo.bin'),
    resolve(root, '../../data/models/ggml-large-v3-turbo.bin')
  ].find(candidate => existsSync(candidate))
  if (!model || !existsSync(model)) throw new Error('Existing local model required; set JIDO_STANDALONE_MODEL. This test never downloads it.')
  symlinkSync(model, join(profile, 'models/ggml-large-v3-turbo.bin'))
  writeFileSync(join(profile, '.env'), '')
  writeFileSync(join(profile, 'settings.json'), JSON.stringify({ processingMode: 'local', uiLanguage: 'ja', openaiApiKey: '' }))
  // These are the production debug/my/remote ports. Refuse before app startup
  // instead of letting Whisper's ordinary orphan-recovery take another owner.
  for (const port of [8299, 8178, 8179]) {
    const probe = createServer()
    await new Promise<void>((resolvePort, reject) => {
      probe.once('error', reject)
      probe.listen(port, '127.0.0.1', () => probe.close(() => resolvePort()))
    })
  }
  const setup = join(root, 'vendor/bin/audio-setup')
  const audioStatus = () => JSON.parse(execFileSync(setup, ['status'], { encoding: 'utf8' })) as {
    defaultInput: string; defaultOutput: string; devices: Array<{ name: string; uid: string }>
  }
  const originalDevices = audioStatus()
  const virtualMic = resolveVirtualMicName(originalDevices.devices.map(device => device.name))
  expect(virtualMic, 'installed virtual microphone').not.toBeNull()
  const virtualUid = originalDevices.devices.find(device => device.name === virtualMic)!.uid
  expect(originalDevices.defaultInput, 'begin from a real microphone route').not.toBe(virtualUid)
  const aiff = join(profile, 'zh.aiff'), wav = join(profile, 'zh.wav')
  execFileSync('/usr/bin/say', ['-v', 'Tingting', '-o', aiff, '我们下周五进行预算审查。'])
  execFileSync('/usr/bin/afconvert', ['--no-filler', '-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', aiff, wav])
  const pcm = parseWavPcm16(readFileSync(wav))!
  expect(pcm).toMatchObject({ channels: 1, sampleRate: 16_000 })
  const wrapper = join(profile, 'offline-electron')
  writeFileSync(wrapper, '#!/bin/sh\nexec /usr/bin/sandbox-exec -f "$JIDO_STANDALONE_POLICY" "$JIDO_STANDALONE_ELECTRON" "$@"\n', { mode: 0o700 })
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', TMPDIR: process.env.TMPDIR ?? tmpdir(),
    NODE_ENV: 'test', JIDO_E2E: '1', JIDO_E2E_MIC: 'off', JIDO_PROCESSING_MODE: 'local',
    JIDO_STT_ENGINE: 'localWhisper', JIDO_VIRTUAL_MIC: virtualMic!,
    DOTENV_CONFIG_PATH: join(profile, '.env'), OPENAI_API_KEY: '',
    JIDO_STANDALONE_POLICY: join(root, 'scripts/e2e/offline.sb'),
    JIDO_STANDALONE_ELECTRON: join(root, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
  }
  const app = await electron.launch({ executablePath: wrapper,
    // Chromium cannot install a second Seatbelt policy inside sandbox-exec.
    // This test instance retains the outer network-denying OS sandbox.
    args: ['--no-sandbox', `--user-data-dir=${profile}`, join(root, 'out/main/index.js')], env })
  const logs: string[] = []
  app.process().stdout?.on('data', data => logs.push(String(data)))
  app.process().stderr?.on('data', data => logs.push(String(data)))
  const meter = spawn(join(root, 'vendor/bin/audio-monitor'), [virtualMic!, '100'], { stdio: ['ignore', 'pipe', 'pipe'] })
  const samples: Array<{ at: number; rms: number }> = []
  const lines = createInterface({ input: meter.stdout! })
  lines.on('line', line => {
    const [at, rms] = line.trim().split(/\s+/).map(Number)
    if (Number.isFinite(at) && Number.isFinite(rms)) samples.push({ at, rms })
  })
  meter.stderr?.on('data', data => logs.push(`[meter] ${data}`))
  const observations: Array<{ at: number; state: DebugState }> = []
  const state = async (): Promise<DebugState> => {
    const response = await fetch('http://127.0.0.1:8299/state', { signal: AbortSignal.timeout(3_000) })
    expect(response.ok).toBe(true)
    const value = await response.json() as DebugState
    observations.push({ at: Date.now(), state: value })
    expect(value.status.listening).toBe(false)
    expect(value.status.recordingEnabled ?? false).toBe(false)
    return value
  }
  const journals = () => existsSync(join(profile, 'sessions'))
    ? readdirSync(join(profile, 'sessions')).filter(name => existsSync(join(profile, 'sessions', name, 'segments.jsonl'))).sort() : []
  const journal = (name: string) => readFileSync(join(profile, 'sessions', name, 'segments.jsonl'), 'utf8')
  let closed = false
  try {
    expect(await app.evaluate(({ app }) => app.getPath('userData'))).toBe(profile)
    const main = await app.firstWindow()
    await expect(main.locator('.cockpit')).toBeVisible()
    await expect.poll(() => state().then(value => value.speakPhase), { timeout: 60_000 }).toBe('idle')
    const language = await main.evaluate(async () => {
      const current = await window.cockpit!.languagePreferencesSnapshot()
      if (!current.ok) throw new Error(current.reason)
      return window.cockpit!.languagePreferencesCommand({ kind: 'set_pair', selfLanguage: 'zh-Hans', otherLanguage: 'ja',
        expectedRevision: current.snapshot.preferences.revision })
    })
    expect(language.ok).toBe(true)
    await expect.poll(() => main.evaluate(() => window.cockpit!.languagePreferencesSnapshot())).toMatchObject({
      ok: true, snapshot: { hydration: 'ready', pending: false, preferences: { selfLanguage: 'zh-Hans', otherLanguage: 'ja' } }
    })
    await expect.poll(() => main.evaluate(() => window.cockpit!.localTranslationReadiness({ source: 'zh-Hans', target: 'ja' })),
      { timeout: 30_000 }).toMatchObject({ ok: true, readiness: 'installed' })
    // 旧 Whisper モデルの準備待ちは撤去(S62-1: 認識は Apple のみで、逐次通訳の開始時に起動する)
    // Installed OS assets do not authorize an unqualified product capability.
    // Retain the existing catalog boundary and check it before the successful lane.
    expect(() => selectApplicationForProcessingMode({ myLanguage: 'zh-Hans', meetingLanguage: 'ja' },
      'consecutive', 'local', false, productionLanguageCatalog)).toThrow('local_capability_unavailable')
    await main.evaluate(() => window.cockpit!.speakPtt('tap'))
    // S4-7: 収録前の拒否は理由つきの not_started(「もう一度お話しください」の failed ではない)
    await expect.poll(() => main.evaluate(() => window.cockpit!.getSpeakState())).toMatchObject({
      phase: 'idle', terminal: { kind: 'not_started', guard: { reason: 'pair_unavailable' } }
    })
    expect(journals()).toEqual([])
    expect((await state()).ttsAudioBytes).toBe(0)
    const allowedLanguage = await main.evaluate(async () => {
      const current = await window.cockpit!.languagePreferencesSnapshot()
      if (!current.ok) throw new Error(current.reason)
      return window.cockpit!.languagePreferencesCommand({ kind: 'set_pair', selfLanguage: 'zh-Hans', otherLanguage: 'en',
        expectedRevision: current.snapshot.preferences.revision })
    })
    expect(allowedLanguage.ok).toBe(true)
    await expect.poll(() => main.evaluate(() => window.cockpit!.languagePreferencesSnapshot())).toMatchObject({
      ok: true, snapshot: { hydration: 'ready', pending: false, preferences: { selfLanguage: 'zh-Hans', otherLanguage: 'en' } }
    })
    await expect.poll(() => main.evaluate(() => window.cockpit!.localTranslationReadiness({ source: 'zh-Hans', target: 'en' })),
      { timeout: 30_000 }).toMatchObject({ ok: true, readiness: 'installed' })
    const loopbackReadiness = await main.evaluate(() => window.cockpit!.runAudioSelfTest())
    writeFileSync(join(evidence, 'preparation.json'), JSON.stringify({ profile, loopbackReadiness, language: allowedLanguage }, null, 2))
    expect(loopbackReadiness, 'production virtual-mic readiness guard').toBe('ok')
    const initial = await state()
    await main.evaluate(() => window.cockpit!.speakPtt('tap'))
    await expect.poll(() => state().then(value => value.speakPhase), { timeout: 30_000 }).toBe('recording')
    expect(audioStatus().defaultInput).toBe(virtualUid)
    const firstRecord = journals()[0]
    expect(firstRecord).toBeTruthy()
    const injection = await fetch('http://127.0.0.1:8299/inject/mic?finalize=1', {
      method: 'POST', body: new Uint8Array(pcm.data), signal: AbortSignal.timeout(30_000)
    })
    expect(injection.ok).toBe(true)
    const commitAt = Date.now()
    await main.evaluate(() => window.cockpit!.speakPtt('tap'))
    await expect.poll(async () => {
      const value = await state()
      // S14 flow counters belong to live streaming. Local TTS publishes its
      // own drained-frame terminal; actual signal still requires the meter below.
      return ttsPlaybackCompleted(value, initial)
    }, { timeout: 90_000, intervals: [200] }).toBe(true)
    const completed = await state()
    const completedAt = Date.now()
    expect(completed.rtAudioBytes).toBe(0)
    expect(completed.listenFlow.remote).toEqual(initial.listenFlow.remote)
    expect(completed.segments.some(segment => /下周五|预算/.test(segment.text) && /[A-Za-z]/.test(segment.translations?.en ?? ''))).toBe(true)
    // Signal presence, not a voice-quality claim; mono loopback may attenuate 16 channels.
    const peak = Math.max(0, ...samples.filter(sample => sample.at >= commitAt).map(sample => sample.rms))
    expect(peak, 'actual virtual-mic signal after TTS commit').toBeGreaterThan(0.0001)
    await expect.poll(() => audioStatus().defaultInput).toBe(originalDevices.defaultInput)
    await main.evaluate(() => window.cockpit!.listenStop())
    const firstBytes = journal(firstRecord)
    expect(firstBytes).toContain('meetingFinalization')
    expect(readFileSync(join(profile, 'sessions', firstRecord, 'transcript.md'), 'utf8')).toMatch(/下周五|预算/)
    expect(existsSync(join(profile, 'sessions', firstRecord, 'minutes.md'))).toBe(false)
    await main.evaluate(() => window.cockpit!.speakPtt('tap'))
    await expect.poll(() => state().then(value => value.speakPhase)).toBe('recording')
    expect(journals()).toHaveLength(2)
    await main.evaluate(() => window.cockpit!.speakCancel())
    await expect.poll(() => main.evaluate(() => window.cockpit!.getSpeakState())).toMatchObject({ phase: 'idle', terminal: { kind: 'cancelled' } })
    await main.evaluate(() => window.cockpit!.listenStop())
    await expect.poll(() => audioStatus().defaultInput).toBe(originalDevices.defaultInput)
    expect((await state()).ttsAudioBytes).toBe(completed.ttsAudioBytes)
    expect(journal(firstRecord)).toBe(firstBytes)
    await main.evaluate(() => window.cockpit!.speakPtt('tap'))
    await expect.poll(() => state().then(value => value.speakPhase)).toBe('recording')
    await app.close(); closed = true
    await expect.poll(() => audioStatus().defaultInput).toBe(originalDevices.defaultInput)
    expect(audioStatus().defaultOutput).toBe(originalDevices.defaultOutput)
    for (const name of journals()) {
      const bytes = journal(name)
      expect(bytes).toContain('meetingFinalization')
      for (const line of bytes.trim().split('\n')) expect(() => JSON.parse(line)).not.toThrow()
    }
    expect(logs.join('')).not.toMatch(/stt engine=openai|channel=remote|CloudRelay|system audio tap started/)
    writeFileSync(join(evidence, 'result.json'), JSON.stringify({ profile, qualifiedPair: 'zh-Hans→en',
      rejectedPair: { pair: 'zh-Hans→ja', reason: 'local_capability_unavailable', journalsCreated: 0 }, peak, commitToIdleMs: completedAt - commitAt,
      journals: journals(), originalDevices, finalDevices: audioStatus(), completed }, null, 2))
  } finally {
    if (!closed) await app.close().catch(error => logs.push(`close: ${String(error)}`))
    meter.kill(); lines.close()
    writeFileSync(join(evidence, 'app.log'), logs.join(''))
    writeFileSync(join(evidence, 'observations.json'), JSON.stringify({ profile, observations, samples }, null, 2))
    // Test-owned profile contains the product's ordinary crash recovery record.
    // Restore only this test's saved UID if graceful app cleanup could not do it.
    if (audioStatus().defaultInput !== originalDevices.defaultInput && existsSync(join(profile, 'audio-state.json'))) {
      execFileSync(setup, ['set-default-input', originalDevices.defaultInput])
    }
  }
})
