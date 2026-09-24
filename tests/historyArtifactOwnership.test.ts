import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const minutesMock = vi.hoisted(() => ({
  title: vi.fn(),
  saveTitle: vi.fn(),
  generate: vi.fn(),
  send: vi.fn(),
  savedOptions: [] as Array<{ cache?: unknown }>,
  instances: [] as Array<{ options?: { cache?: unknown }; llm: unknown; previous: string | null; updates: unknown[][] }>
}))

vi.mock('../src/main/minutesFile', () => ({ saveMinutesToFolder: () => '/tmp/minutes-export-test.md' }))

vi.mock('../src/main/ipcSend', () => ({ sendToWindow: minutesMock.send }))
vi.mock('../src/main/pipeline/minutes/TitleGenerator', () => ({ generateMeetingTitle: minutesMock.title }))
vi.mock('../src/main/pipeline/minutes/MinutesGenerator', () => ({
  MinutesGenerator: class {
    constructor(_llm: unknown, options: { cache?: unknown }) { minutesMock.savedOptions.push(options) }
    generate = minutesMock.generate
    // S74-1: listen は Markdown と構造化を 1 回で取る。既存の generate モックをそのまま使う
    generateWithStructure = async (...args: unknown[]) =>
      ({ markdown: await (minutesMock.generate as (...a: unknown[]) => Promise<string>)(...args), structured: null })
  }
}))

vi.mock('../src/main/pipeline/stt', () => import('./helpers/listenSttMock'))
vi.mock('../src/main/pipeline/llm', () => import('./helpers/llmMock'))
vi.mock('../src/main/settings', () => import('./helpers/settingsMock'))
vi.mock('../src/main/pipeline/translate/openai', () => import('./helpers/translatorMock'))
// 字幕翻訳は常に端末内 Apple(S69-2)。本物の翻訳ヘルパーを起動しない(新しいノートの境界は訳の排水を待つ=L13)
vi.mock('../src/main/pipeline/translate/appleMt', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/main/pipeline/translate/appleMt')>(),
  AppleTranslator: (await import('./helpers/translatorMock')).LlmTranslator
}))
vi.mock('../src/main/pipeline/minutes/LiveMinutesGenerator', () => ({
  LiveMinutesGenerator: class {
    readonly llm: unknown
    previous: string | null = null
    updates: unknown[][] = []

    constructor(llm: unknown, _store: unknown, readonly options?: { cache?: unknown }) {
      this.llm = llm
      minutesMock.instances.push(this)
    }

    async update(...args: unknown[]): Promise<object> {
      this.updates.push(args)
      return { currentIssue: '', points: [], decisions: [], openQuestions: [] }
    }

    replaceLlm(_llm: unknown): void {}
  }
}))

import { getLlm, resetLlmMock } from './helpers/llmMock'
import { resetListenSttMock } from './helpers/listenSttMock'
import { resetSettingsMock } from './helpers/settingsMock'
import { resetTranslatorMock } from './helpers/translatorMock'
import { ListenPipeline } from '../src/main/listen'

async function flush(): Promise<void> {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}

beforeEach(() => {
  historyFixture.root = mkdtempSync(join(tmpdir(), 'jido-artifact-owner-'))
  historyFixture.beforeTrash = null
  minutesMock.instances.length = 0
  minutesMock.savedOptions.length = 0
  resetListenSttMock()
  resetLlmMock()
  resetSettingsMock()
  resetTranslatorMock()
})

afterEach(() => {
  rmSync(historyFixture.root, { recursive: true, force: true })
  vi.resetAllMocks()
})


import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync, renameSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const historyFixture = vi.hoisted(() => ({ root: '', beforeTrash: null as null | ((path: string) => Promise<void>) }))
vi.mock('electron', () => ({
  app: { getPath: () => historyFixture.root, isPackaged: false },
  Menu: { buildFromTemplate: () => ({ popup() {} }) },
  shell: { trashItem: async (path: string) => { await historyFixture.beforeTrash?.(path); const fs = await import('node:fs/promises'); await fs.rm(path, { recursive: true, force: true }) } }
}))
import { listHistory, runHistoryBatch } from '../src/main/history'


const stamp = 'meeting-20260910-135000'
const source = [{ id: '1', text: 'Synthetic source', speaker: 'S1', lang: 'zh', isFinal: true, startMs: 0 }]
async function fixture(v2 = true): Promise<{ pipeline: ListenPipeline; sessionDir: string | null }> {
  const sessionDir = v2 ? join(historyFixture.root, 'sessions', stamp) : null
  if (sessionDir) {
    mkdirSync(sessionDir, { recursive: true })
    writeFileSync(join(sessionDir, 'segments.jsonl'), '')
  }
  mkdirSync(join(historyFixture.root, 'transcripts'), { recursive: true })
  writeFileSync(join(historyFixture.root, 'transcripts', stamp + '.md'), 'Synthetic source')
  const pipeline = new ListenPipeline(() => null)
  await flush()
  getLlm.mockResolvedValue({ local: true })
  minutesMock.title.mockResolvedValue('Synthetic title')
  minutesMock.generate.mockResolvedValue('Synthetic minutes')
  return { pipeline, sessionDir }
}
function save(pipeline: ListenPipeline, sessionDir: string | null): Promise<void> {
  return (pipeline as unknown as { saveAutomaticMinutes: (...args: unknown[]) => Promise<void> }).saveAutomaticMinutes(
    historyFixture.root, stamp, source, { agenda: '', glossary: [] }, 'zh', 'detailed', sessionDir, { kind: 'complete' })
}
const trash = (): ReturnType<typeof runHistoryBatch> => runHistoryBatch({
  operationId: '00000000-0000-4000-8000-000000000001', stamps: [stamp], action: { kind: 'trash-meetings' }
}, null)
function expectDeleted(): void {
  expect(existsSync(join(historyFixture.root, 'minutes', stamp + '.md'))).toBe(false)
  expect(listHistory().entries).toEqual([])
  const meta = JSON.parse(readFileSync(join(historyFixture.root, 'history-meta.json'), 'utf8'))
  expect(meta.sessions[stamp]).toBeUndefined()
}

it.each([
  [true, 'title'], [true, 'minutes'], [false, 'title'], [false, 'minutes']
] as const)('S35: deletion revokes a delayed v2=%s %s result', async (v2, phase) => {
  const { pipeline, sessionDir } = await fixture(v2)
  let finish!: (value: string) => void
  const delayed = minutesMock[phase === 'title' ? 'title' : 'generate']
  delayed.mockReturnValue(new Promise<string>(resolve => { finish = resolve }))
  const saving = save(pipeline, sessionDir)
  await flush()
  expect(delayed).toHaveBeenCalled()
  expect((await trash()).kind).toBe('success')
  finish('Late generated content')
  await saving
  expectDeleted()
  if (phase === 'title') expect(minutesMock.generate).not.toHaveBeenCalled()
})

it('S35: deletion includes a derivative created while source trash is pending', async () => {
  const { pipeline, sessionDir } = await fixture()
  let finish!: (value: string) => void
  minutesMock.generate.mockReturnValue(new Promise<string>(resolve => { finish = resolve }))
  const saving = save(pipeline, sessionDir)
  await flush()
  let release!: () => void
  let entered!: () => void
  const deletingSource = new Promise<void>(resolve => { entered = resolve })
  historyFixture.beforeTrash = async path => {
    if (path === sessionDir) { entered(); await new Promise<void>(resolve => { release = resolve }) }
  }
  const deleting = trash()
  await deletingSource
  finish('Completed before source trash effect')
  await saving
  expect(existsSync(join(historyFixture.root, 'minutes', stamp + '.md'))).toBe(true)
  release()
  expect((await deleting).kind).toBe('success')
  expectDeleted()
})

it('S35: replacing a source at the same path revokes its old background result', async () => {
  const { pipeline, sessionDir } = await fixture()
  let finish!: (value: string) => void
  minutesMock.generate.mockReturnValue(new Promise<string>(resolve => { finish = resolve }))
  const saving = save(pipeline, sessionDir)
  await flush()
  renameSync(sessionDir!, sessionDir + '-previous')
  mkdirSync(sessionDir!)
  writeFileSync(join(sessionDir!, 'segments.jsonl'), '')
  finish('Previous owner result')
  await saving
  expect(existsSync(join(historyFixture.root, 'minutes', stamp + '.md'))).toBe(false)
})

it('S35: an unchanged meeting saves both compatible minutes files', async () => {
  const { pipeline, sessionDir } = await fixture()
  await save(pipeline, sessionDir)
  expect(readFileSync(join(historyFixture.root, 'minutes', stamp + '.md'), 'utf8')).toBe('Synthetic minutes\n')
  expect(readFileSync(join(sessionDir!, 'minutes.md'), 'utf8')).toBe('Synthetic minutes\n')
})

it('S35: Listen adopts the exclusively allocated stamp for every later artifact', async () => {
  const { pipeline } = await fixture()
  const internals = pipeline as unknown as { openMeetingLog: (stamp: string) => void; closeMeetingLog: () => Promise<void> }
  internals.openMeetingLog(stamp)
  expect(pipeline.currentSessionStamp()).toBe('meeting-20260910-135001')
  expect(pipeline.currentSessionDir()).toBe(join(historyFixture.root, 'sessions', 'meeting-20260910-135001'))
  await internals.closeMeetingLog()
})

it('L-A3/S72-3: 同じノートの古い議事録生成が後から完了しても、新しい生成の結果を上書きしない', async () => {
  const { pipeline, sessionDir } = await fixture()
  let finishFirst!: (value: string) => void
  minutesMock.generate
    .mockReturnValueOnce(new Promise<string>(resolve => { finishFirst = resolve }))
    .mockResolvedValueOnce('Minutes after resume (run 1 + run 2)')
  minutesMock.title.mockResolvedValueOnce('Run 1 title').mockResolvedValueOnce('Run 2 title')
  const first = save(pipeline, sessionDir) // 停止①: 生成が遅い
  await flush()
  await save(pipeline, sessionDir) // 再開→停止②: 累積の生成が先に終わる
  finishFirst('Minutes of run 1 only')
  await first
  expect(readFileSync(join(historyFixture.root, 'minutes', stamp + '.md'), 'utf8')).toContain('Minutes after resume')
  expect(readFileSync(join(sessionDir!, 'minutes.md'), 'utf8')).toContain('Minutes after resume')
})
