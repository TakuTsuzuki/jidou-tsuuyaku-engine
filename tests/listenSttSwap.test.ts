/**
 * S11-7 / CORE-2 / R26-6 / S72: STT セッション交換(言語切替・provider 切替・新しいノート)の単一手順。
 * 監査 2026-09-24(Astra L-A1/L-A2/L-A6)の反例を固定する:
 * - 交換の瞬間に話していた発話(投入済み・未確定)を失わない。旧セッションが確定を返せば旧世代で 1 回、
 *   返さなければ未確定区間を journal から新セッションへ byte-exact に再投入する(二重にしない)
 * - 旧言語の自分レーン確定を新しい言語設定で捨てない(旧 selection で完走)
 * - 会議中の「新しいノート」は境界前の発話を旧ノートに残し、新ノートへ混ぜない
 * - 交換の待機中に会議が停止・再開しても、古い交換が STT を復活させたり新しい run を上書きしない
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'

const electronMock = vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs')
  const { tmpdir } = require('node:os') as typeof import('node:os')
  const { join } = require('node:path') as typeof import('node:path')
  return { userDataDir: mkdtempSync(join(tmpdir(), 'listen-stt-swap-test-')) }
})

vi.mock('electron', () => ({
  app: { getPath: () => electronMock.userDataDir, getLocale: () => 'ja' },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) }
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

import { listenSessions, resetListenSttMock, type MockListenSession } from './helpers/listenSttMock'
import { resetLlmMock } from './helpers/llmMock'
import { resetSettingsMock } from './helpers/settingsMock'
import { resetTranslatorMock, setTranslatorStreamFactory } from './helpers/translatorMock'
import { ListenPipeline } from '../src/main/listen'

async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

/** 1 journal frame(config.journal.frameMs=50ms)分の 16kHz/mono PCM16。index ごとに中身を変え、byte-exact な再投入を確かめる */
const pcm = (index: number): ArrayBuffer => {
  const bytes = new Uint8Array(1600)
  bytes.fill((index % 250) + 1)
  return bytes.buffer
}

const latest = (channel: 'remote' | 'my'): MockListenSession =>
  listenSessions.filter((session) => (session.opts.channel ?? 'remote') === channel).at(-1)!
const sessionsOf = (channel: 'remote' | 'my'): MockListenSession[] =>
  listenSessions.filter((session) => (session.opts.channel ?? 'remote') === channel)

async function started(langs = { meetingLang: 'en' as const, myLang: 'ja' as const }): Promise<ListenPipeline> {
  const win = { webContents: { send: vi.fn() } } as unknown as BrowserWindow
  const pipeline = new ListenPipeline(() => win)
  await flush()
  await pipeline.start(langs)
  await flush()
  return pipeline
}

const finalTexts = (pipeline: ListenPipeline): string[] => pipeline.getStore().finalSegments().map((s) => s.text)

beforeEach(() => {
  resetListenSttMock()
  resetLlmMock({ local: false, label: 'test-llm' })
  resetSettingsMock()
  resetTranslatorMock()
})

afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('S11-7/CORE-2: 言語切替の瞬間に話していた発話を失わない', () => {
  it('旧セッションが flush で返した確定は旧世代で 1 回だけ残り、その区間を新セッションへ再投入しない', async () => {
    const pipeline = await started()
    const old = latest('remote')
    for (let i = 0; i < 10; i++) pipeline.pushAudio(pcm(i))
    expect(old.sendAudio).toHaveBeenCalledTimes(10)
    // 10 フレーム=500ms。flush で確定が返る(Apple の終端 final)
    old.flush.mockImplementation(() => {
      old.emit({ utteranceId: 'in-flight', text: 'The budget is fine.', isFinal: true, lang: 'en', startMs: 0, endMs: 500 })
    })

    await pipeline.setLangsLive({ meetingLang: 'zh', myLang: 'ja' })
    await flush()

    expect(finalTexts(pipeline)).toEqual(['The budget is fine.'])
    const replacement = latest('remote')
    expect(replacement).not.toBe(old)
    expect(replacement.opts.language).toBe('zh')
    expect(replacement.sendAudio).not.toHaveBeenCalled()
  })

  it('旧セッションが確定を返さなければ、未確定区間を新セッションへ byte-exact に再投入する(二重にしない)', async () => {
    const pipeline = await started()
    const old = latest('remote')
    for (let i = 0; i < 10; i++) pipeline.pushAudio(pcm(i))
    old.emit({ utteranceId: 'done', text: 'Committed already.', isFinal: true, lang: 'en', startMs: 0, endMs: 200 })

    await pipeline.setLangsLive({ meetingLang: 'zh', myLang: 'ja' })
    await flush()
    // 交換後に旧セッションから遅れて来た結果は受け取らない(再投入分と二重になるため)
    old.emit({ utteranceId: 'late', text: 'Late old result.', isFinal: true, lang: 'en', startMs: 200, endMs: 500 })

    const replacement = latest('remote')
    // 確定済み 200ms(4 フレーム)より後の 6 フレームだけを、元の順で
    expect(replacement.sendAudio).toHaveBeenCalledTimes(6)
    for (let i = 0; i < 6; i++) {
      expect(Buffer.from(replacement.sendAudio.mock.calls[i][0] as Buffer).equals(Buffer.from(pcm(i + 4)))).toBe(true)
    }
    expect(finalTexts(pipeline)).toEqual(['Committed already.'])
  })

  it('交換中に届いた音声は失わず、再投入分の後に新セッションへ届く', async () => {
    const pipeline = await started()
    const old = latest('remote')
    for (let i = 0; i < 3; i++) pipeline.pushAudio(pcm(i))
    let releaseClose!: () => void
    old.close.mockImplementation(() => new Promise<void>((resolve) => { releaseClose = resolve }))

    const switching = pipeline.setLangsLive({ meetingLang: 'zh', myLang: 'ja' })
    await flush()
    for (let i = 3; i < 5; i++) pipeline.pushAudio(pcm(i))
    expect(old.sendAudio).toHaveBeenCalledTimes(3)
    releaseClose()
    await switching
    await flush()

    const replacement = latest('remote')
    expect(replacement.sendAudio).toHaveBeenCalledTimes(5)
    for (let i = 0; i < 5; i++) {
      expect(Buffer.from(replacement.sendAudio.mock.calls[i][0] as Buffer).equals(Buffer.from(pcm(i)))).toBe(true)
    }
  })

  it('自分レーン: 旧言語(ja)の確定を、新しい自分の言語(ko)の gate で捨てない', async () => {
    const pipeline = await started()
    const old = latest('my')
    old.flush.mockImplementation(() => {
      old.emit({ utteranceId: 'me-in-flight', text: '切り替える直前の発言です。', isFinal: true, lang: 'ja', startMs: 0, endMs: 900 })
    })

    await pipeline.setLangsLive({ meetingLang: 'en', myLang: 'ko' })
    await flush()

    expect(finalTexts(pipeline)).toEqual(['切り替える直前の発言です。'])
    expect(latest('my').opts.language).toBe('ko')
  })
})

describe('S72/R17: 会議中の「新しいノート」は境界前の発話を旧ノートに残す', () => {
  it('旧セッションの終端確定は旧ノートの派生物に入り、新ノートの発言ログには入らない', async () => {
    const pipeline = await started()
    const oldRemote = latest('remote')
    oldRemote.emit({ utteranceId: 'before', text: 'Before the new note.', isFinal: true, lang: 'en', startMs: 0, endMs: 500 })
    for (let i = 0; i < 10; i++) pipeline.pushAudio(pcm(i))
    oldRemote.flush.mockImplementation(() => {
      oldRemote.emit({ utteranceId: 'boundary', text: 'Spoken right at the boundary.', isFinal: true, lang: 'en', startMs: 0, endMs: 200 })
    })
    const saved = vi.spyOn(pipeline as unknown as { saveAutomaticArtifacts: (...args: unknown[]) => void }, 'saveAutomaticArtifacts')
      .mockImplementation(() => undefined)

    await pipeline.resetThread('meeting-20990101-000000')
    await flush()

    const oldNoteTexts = (saved.mock.calls[0]?.[1] as Array<{ text: string }> | undefined)?.map((s) => s.text)
    expect(oldNoteTexts).toEqual(['Before the new note.', 'Spoken right at the boundary.'])
    expect(finalTexts(pipeline)).toEqual([])
    // 旧セッションは閉じられ、新ノートは新しいセッションで聞く
    expect(oldRemote.close).toHaveBeenCalled()
    const newRemote = latest('remote')
    expect(newRemote).not.toBe(oldRemote)
    oldRemote.emit({ utteranceId: 'stale', text: 'Stale old-note event.', isFinal: true, lang: 'en', startMs: 300, endMs: 400 })
    newRemote.emit({ utteranceId: 'after', text: 'In the new note.', isFinal: true, lang: 'en', startMs: 0, endMs: 300 })
    expect(finalTexts(pipeline)).toEqual(['In the new note.'])
  })
})

describe('R10/S60-7: 交換の待機中に会議が止まっても STT を復活させない', () => {
  it('言語切替の旧 close 待ちの間に停止したら、close 後に新しいセッションを採用しない', async () => {
    const pipeline = await started()
    const oldRemote = latest('remote')
    let releaseClose!: () => void
    oldRemote.close.mockImplementation(() => new Promise<void>((resolve) => { releaseClose = resolve }))

    const switching = pipeline.setLangsLive({ meetingLang: 'zh', myLang: 'ja' })
    await flush()
    const stopping = pipeline.stop()
    await flush()
    releaseClose()
    await Promise.all([switching, stopping])
    await flush()

    expect(pipeline.getStatus().listening).toBe(false)
    expect(sessionsOf('remote')).toHaveLength(1)
    expect(sessionsOf('my')).toHaveLength(1)
  })

  it('停止→再開を挟んでも、古い交換は新しい run のセッションを上書きしない', async () => {
    const pipeline = await started()
    const oldRemote = latest('remote')
    let releaseClose!: () => void
    oldRemote.close.mockImplementation(() => new Promise<void>((resolve) => { releaseClose = resolve }))

    const switching = pipeline.setLangsLive({ meetingLang: 'zh', myLang: 'ja' })
    await flush()
    const stopping = pipeline.stop()
    await flush()
    releaseClose()
    await stopping
    await pipeline.start({ meetingLang: 'en', myLang: 'ja' })
    await switching
    await flush()

    const runRemote = sessionsOf('remote')
    expect(runRemote).toHaveLength(2) // 最初の run + 再開した run。古い交換は追加しない
    pipeline.pushAudio(pcm(1))
    expect(runRemote[1].sendAudio).toHaveBeenCalledTimes(1)
  })
})

describe('S20-1: 処理モードの切替は STT を張り直さない(認識は両モードとも端末内 Apple)', () => {
  it('Boost への切替と Local 復帰で STT セッション数は変わらず、未確定の発話も切れない', async () => {
    const pipeline = await started()
    const remote = latest('remote')
    for (let i = 0; i < 4; i++) pipeline.pushAudio(pcm(i))
    await pipeline.applyProcessingModeChange({ deferAudioUntilProcessingCommit: true })
    // Boost の公開前でも字幕の認識は止めない(STT への投入を保留しない)
    pipeline.pushAudio(pcm(4))
    expect(remote.sendAudio).toHaveBeenCalledTimes(5)
    pipeline.releaseProviderEffectsAfterProcessingCommit()
    await pipeline.applyProcessingModeChange()
    expect(sessionsOf('remote')).toHaveLength(1)
    expect(sessionsOf('my')).toHaveLength(1)
    expect(remote.close).not.toHaveBeenCalled()
  })
})

describe('L13/S1-12(監査 2026-09-24、Astra 検証): STT 交換中は健全性チェックが STT を勝手に再開しない', () => {
  it('新しいノートの境界で訳の排水を待つ間、自分側 STT を再開せず、境界の後に生きている STT は1つ', async () => {
    vi.useFakeTimers()
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    setTranslatorStreamFactory(() => (async function *translate(): AsyncGenerator<string> {
      await gate
      yield '境界の直前の訳'
    })())
    const pipeline = await started()
    latest('remote').emit({ utteranceId: 'u1', text: 'Right before the boundary.', isFinal: true, lang: 'en', startMs: 0, endMs: 500 })
    await flush()
    const myBefore = sessionsOf('my').length

    const reset = pipeline.resetThread('meeting-20990101-000009')
    await vi.advanceTimersByTimeAsync(4_500) // 健全性チェック(2秒周期)を2回またぐ。訳の排水の上限5秒より前
    expect(sessionsOf('my')).toHaveLength(myBefore)

    release()
    await vi.advanceTimersByTimeAsync(100)
    await reset
    await vi.advanceTimersByTimeAsync(100)
    const mine = sessionsOf('my')
    expect(mine).toHaveLength(myBefore + 1)
    for (const session of mine.slice(0, -1)) expect(session.close).toHaveBeenCalled()
  })

  it('言語切替で旧セッションの flush が戻らない間も、自分側 STT を再開せず、交換の後に生きている STT は1つ', async () => {
    vi.useFakeTimers()
    const pipeline = await started()
    const oldMy = latest('my')
    oldMy.flush.mockImplementation(() => new Promise<void>(() => undefined)) // 2秒の上限まで戻らない
    const myBefore = sessionsOf('my').length

    const switching = pipeline.setLangsLive({ meetingLang: 'zh', myLang: 'ja' })
    await vi.advanceTimersByTimeAsync(1_900)
    expect(sessionsOf('my')).toHaveLength(myBefore)
    await vi.advanceTimersByTimeAsync(3_000)
    await switching
    await vi.advanceTimersByTimeAsync(100)
    const mine = sessionsOf('my')
    expect(mine).toHaveLength(myBefore + 1)
    for (const session of mine.slice(0, -1)) expect(session.close).toHaveBeenCalled()
  })
})


describe('Astra V2/S72: 訳の排水中の言語切替はノート境界へ再開を任せる', () => {
  it('境界後PCMは新ノートへ渡り、旧ノートへ混ざる中間セッションを作らない', async () => {
    vi.useFakeTimers()
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    setTranslatorStreamFactory(() => (async function* () { await gate; yield '訳' })())
    const pipeline = await started()
    const oldRemote = latest('remote')
    oldRemote.emit({ utteranceId: 'before', text: 'Before boundary.', isFinal: true, lang: 'en', startMs: 0, endMs: 500 })
    await flush()
    const saved = vi.spyOn(pipeline as unknown as { saveAutomaticArtifacts: (...args: unknown[]) => void }, 'saveAutomaticArtifacts').mockImplementation(() => undefined)
    const reset = pipeline.resetThread('meeting-20990101-000010')
    await vi.advanceTimersByTimeAsync(3_000)
    await pipeline.setLangsLive({ meetingLang: 'zh', myLang: 'ko' })
    pipeline.pushAudio(pcm(11))
    expect(sessionsOf('remote')).toHaveLength(1)
    expect(sessionsOf('my')).toHaveLength(1)
    release()
    await vi.advanceTimersByTimeAsync(100)
    await reset
    expect(latest('remote').opts.language).toBe('zh')
    expect(latest('my').opts.language).toBe('ko')
    expect(latest('remote').sendAudio).toHaveBeenCalledExactlyOnceWith(Buffer.from(pcm(11)))
    latest('remote').emit({ utteranceId: 'after', text: '新笔记的发言。', isFinal: true, lang: 'zh', startMs: 0, endMs: 50 })
    expect(finalTexts(pipeline)).toEqual(['新笔记的发言。'])
    expect((saved.mock.calls[0][1] as Array<{ text: string }>).map(s => s.text)).toEqual(['Before boundary.'])
    for (const channel of ['remote', 'my'] as const) {
      expect(sessionsOf(channel)).toHaveLength(2)
      expect(sessionsOf(channel)[0].close).toHaveBeenCalledTimes(1)
    }
  })
})
