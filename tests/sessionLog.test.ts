import { mkdirSync, mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AudioLogWriter, MeetingLogWriter, initMeetingFolder } from '../src/main/sessionLog'
import {
  MEETING_LOG_VERSION,
  encodeEventLine,
  foldAudioChunks,
  foldSegments,
  parseAudioEventLines,
  parseEventLines
} from '@shared/meetingLog'
import type { TranscriptSegment } from '@shared/types'
import { createApplicationSelection } from '@shared/languageProfile'
import { catalogFixture } from './fixtures/languageCatalog'

const seg = (id: string, text: string): TranscriptSegment => ({
  id,
  speaker: 'S1',
  lang: 'en',
  text,
  isFinal: true,
  startMs: 0,
  endMs: 100
})

const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

describe('S35-1 会議フォルダの初期化', () => {
  let base: string
  beforeEach(() => (base = mkdtempSync(join(tmpdir(), 'jido-s35-'))))
  afterEach(() => rmSync(base, { recursive: true, force: true }))

  it('フォルダとmeeting.jsonを作り、UUIDのmeetingIdを発番する', () => {
    const folder = initMeetingFolder(base, {
      stamp: 'meeting-20260816-120000',
      t0WallMs: 1_700_000_000_000,
      myLang: 'ja',
      meetingLang: 'en'
    })
    const meta = JSON.parse(readFileSync(join(folder.dir, 'meeting.json'), 'utf8'))
    expect(meta.formatVersion).toBe(1)
    expect(meta.meetingId).toMatch(/^[0-9a-f-]{36}$/)
    expect(meta.stamp).toBe('meeting-20260816-120000')
    expect(meta.t0WallMs).toBe(1_700_000_000_000)
    // 2会議で別UUID(stamp=IDの弱点解消の要)
    const folder2 = initMeetingFolder(base, {
      stamp: 'meeting-20260816-130000',
      t0WallMs: 1,
      myLang: 'ja',
      meetingLang: 'zh'
    })
    expect(folder2.meta.meetingId).not.toBe(meta.meetingId)
  })

  it('S35-1: 同一秒の会議を排他的に別folderへ確保し、旧metaとログを変えない', async () => {
    const init = { stamp: 'meeting-20260910-120000', t0WallMs: 1000, myLang: 'ja', meetingLang: 'zh' }
    const first = initMeetingFolder(base, init)
    const writer = new MeetingLogWriter(first.segmentsPath, 60_000)
    writer.logUpsert(seg('previous', '旧会議'))
    await writer.close()
    const oldMeta = readFileSync(join(first.dir, 'meeting.json'), 'utf8')
    const second = initMeetingFolder(base, { ...init, t0WallMs: 1900, myLang: 'zh' })
    expect(second.dir).not.toBe(first.dir)
    expect(second.meta.stamp).toBe('meeting-20260910-120001')
    expect(second.meta.t0WallMs).toBe(1900)
    expect(readFileSync(join(first.dir, 'meeting.json'), 'utf8')).toBe(oldMeta)
    expect(parseEventLines(readFileSync(first.segmentsPath, 'utf8')).events).toHaveLength(1)
    expect(existsSync(second.segmentsPath)).toBe(false)
  })

  it('S35-1: legacy transcriptのstampも新規会議へ再使用しない', () => {
    const sessions = join(base, 'sessions')
    mkdirSync(join(base, 'transcripts'))
    writeFileSync(join(base, 'transcripts', 'meeting-20260910-120000.md'), '旧形式')
    const folder = initMeetingFolder(sessions, {
      stamp: 'meeting-20260910-120000', t0WallMs: 1000, myLang: 'ja', meetingLang: 'zh'
    })
    expect(folder.meta.stamp).toBe('meeting-20260910-120001')
    expect(readFileSync(join(base, 'transcripts', 'meeting-20260910-120000.md'), 'utf8')).toBe('旧形式')
  })

  it('meeting.jsonはtmp+renameで原子的に置く(tmpを残さない)', () => {
    const folder = initMeetingFolder(base, {
      stamp: 'meeting-20260816-140000',
      t0WallMs: 1,
      myLang: 'ja',
      meetingLang: 'en'
    })
    expect(existsSync(join(folder.dir, 'meeting.json'))).toBe(true)
    expect(existsSync(join(folder.dir, 'meeting.json.tmp'))).toBe(false)
  })

  it('S11-8: e1 capability baselineを開始成功前の同一meeting.json writeへ保存する', () => {
    const selection = createApplicationSelection(
      { myLanguage: 'ja', meetingLanguage: 'en' },
      'simultaneous',
      'relay',
      { local: true, cloud: 'relay' },
      catalogFixture
    )
    const initialSelection = { ...selection, activeEpoch: 1 }
    const folder = initMeetingFolder(base, {
      stamp: 'meeting-20260816-150000',
      t0WallMs: 10,
      myLang: 'ja',
      meetingLang: 'en',
      initialSelection
    })
    const meta = JSON.parse(readFileSync(join(folder.dir, 'meeting.json'), 'utf8'))
    expect(meta.initialCapabilitySelectionV2).toEqual({
      eventVersion: 2,
      initialSelection: JSON.parse(JSON.stringify(initialSelection))
    })
    expect(existsSync(join(folder.dir, 'meeting.json.tmp'))).toBe(false)
  })
})

describe('S35-5 MeetingLogWriter(非同期直列キュー+群flush)', () => {
  let base: string
  let file: string
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'jido-s35w-'))
    file = join(base, 'segments.jsonl')
  })
  afterEach(() => rmSync(base, { recursive: true, force: true }))

  it('群flush: 複数イベントが1回の追記でまとまり、seqは単調増加する', async () => {
    const w = new MeetingLogWriter(file, 20)
    w.logUpsert(seg('a', 'one'))
    w.logUpsert(seg('b', 'two'))
    expect(existsSync(file)).toBe(false) // ホットパスではまだfsに触れていない
    // 群flush(20ms)後の追記完了を待つ。固定の待ち時間は全体実行の負荷下で足りなかった
    await vi.waitFor(() => expect(parseEventLines(readFileSync(file, 'utf8')).events).toHaveLength(2))
    const { events, seqRegression } = parseEventLines(readFileSync(file, 'utf8'))
    expect(events.map((e) => e.seq)).toEqual([1, 2])
    expect(seqRegression).toBe(false)
  })

  it('close()は未flush分を書き切ってから解決する(終了シーケンスの保存保証)', async () => {
    const w = new MeetingLogWriter(file, 60_000) // flushタイマーは遠い未来
    w.logUpsert(seg('a', 'x'))
    await w.close()
    const { events } = parseEventLines(readFileSync(file, 'utf8'))
    expect(events).toHaveLength(1)
  })

  it('同一idの補正追記→foldで最後が勝つ(実ファイル往復)', async () => {
    const w = new MeetingLogWriter(file, 10)
    w.logUpsert(seg('a', 'First sentence. Second sentence.'))
    w.logUpsert(seg('a', 'First sentence.(送出中断)'))
    await w.close()
    const { events } = parseEventLines(readFileSync(file, 'utf8'))
    const { segments } = foldSegments(events)
    expect(segments).toHaveLength(1)
    expect(segments[0].text).toBe('First sentence.(送出中断)')
  })

  it('永続化していないidのremoveは書かない(partial専用idでログを汚さない)', async () => {
    const w = new MeetingLogWriter(file, 10)
    w.logRemove('never-persisted')
    w.logUpsert(seg('a', 'x'))
    w.logRemove('a')
    await w.close()
    const { events } = parseEventLines(readFileSync(file, 'utf8'))
    expect(events.map((e) => e.kind)).toEqual(['upsert', 'remove'])
  })

  it('書き込み失敗でもclose()は解決する(永続化の失敗で会議を止めない)', async () => {
    const w = new MeetingLogWriter(join(base, 'no-such-dir', 'segments.jsonl'), 10)
    w.logUpsert(seg('a', 'x'))
    await expect(w.close()).resolves.toBeUndefined()
  })

  it('atは会議相対msで単調(注入クロックで検証)', async () => {
    let now = 5_000
    const w = new MeetingLogWriter(file, 10, () => now)
    now = 5_100
    w.logUpsert(seg('a', 'x'))
    now = 5_350
    w.logUpsert(seg('b', 'y'))
    await w.close()
    const { events } = parseEventLines(readFileSync(file, 'utf8'))
    expect(events.map((e) => e.at)).toEqual([100, 350])
  })
})

/**
 * S52-14: 追記失敗chunkの黙殺をやめる。失敗分はバッファへ戻して次flushで再試行し
 * (追記専用ログの順序維持)、恒久ディスクフルでもメモリが有界になるよう保持上限を持つ。
 * onWriteErrorは失敗episodeの初回に1回だけ呼ぶ(UI通知用。回復後の再失敗でもう1回)。
 */
describe('S52-14 追記失敗の再試行・保持上限・onWriteError', () => {
  let base: string
  let dir: string
  let file: string
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'jido-s48-'))
    dir = join(base, 'meeting') // beforeEachでは作らない=ENOENTで追記失敗を再現
    file = join(dir, 'segments.jsonl')
  })
  afterEach(() => rmSync(base, { recursive: true, force: true }))

  it('追記失敗chunkは保持され、回復後に欠落なく順序どおり書かれる', async () => {
    const w = new MeetingLogWriter(file, 20)
    w.logUpsert(seg('a', 'one'))
    await delay(60) // 初回flushはENOENTで失敗(旧実装はここでchunkが永久欠落した)
    expect(existsSync(file)).toBe(false)
    w.logUpsert(seg('b', 'two'))
    mkdirSync(dir, { recursive: true })
    await w.close()
    const { events, seqRegression } = parseEventLines(readFileSync(file, 'utf8'))
    expect(events.map((e) => e.seq)).toEqual([1, 2])
    expect(seqRegression).toBe(false)
  })

  it('L-A5: 書けずに残った行数を返す(close は会議を止めないため解決するが、未保存は隠さない)', async () => {
    const w = new MeetingLogWriter(file, 20)
    w.logUpsert(seg('a', 'one'))
    w.logUpsert(seg('b', 'two'))
    await expect(w.close()).resolves.toBeUndefined()
    expect(w.unwrittenLines()).toBe(2)
  })

  it('L-A5: 保持上限で捨てた行も未保存として数える', async () => {
    const text = 'x'.repeat(100)
    const lineBytes = Buffer.byteLength(
      encodeEventLine({ v: MEETING_LOG_VERSION, seq: 1, at: 0, kind: 'upsert', segment: seg('a', text) })
    )
    const w = new MeetingLogWriter(file, 20, () => 0, { maxRetryBufferBytes: 2 * lineBytes })
    for (const id of ['a', 'b', 'c']) w.logUpsert(seg(id, text))
    await w.close()
    expect(w.unwrittenLines()).toBe(3) // 2行は保持中で書けず、1行は上限で捨てた
  })

  it('L-A5: 回復して書き切れば未保存は 0', async () => {
    const w = new MeetingLogWriter(file, 20)
    w.logUpsert(seg('a', 'one'))
    await delay(60)
    mkdirSync(dir, { recursive: true })
    await w.close()
    expect(w.unwrittenLines()).toBe(0)
  })

  it('新イベントが来なくても次flush周期で再試行される(ヘッダコメントの約束の実装)', async () => {
    const w = new MeetingLogWriter(file, 30)
    w.logUpsert(seg('a', 'x'))
    await delay(90) // 失敗を少なくとも1回経験
    mkdirSync(dir, { recursive: true })
    await delay(150) // close()なしで再試行タイマーだけで書ける
    expect(existsSync(file)).toBe(true)
    await w.close()
    expect(parseEventLines(readFileSync(file, 'utf8')).events).toHaveLength(1)
  })

  it('保持バッファ上限超過は古いイベントから捨てる(恒久ディスクフルでもメモリ有界)', async () => {
    const text = 'x'.repeat(100)
    // 注入クロック固定でat=0=全行同一バイト長。上限=ちょうど2行分
    const lineBytes = Buffer.byteLength(
      encodeEventLine({ v: MEETING_LOG_VERSION, seq: 1, at: 0, kind: 'upsert', segment: seg('a', text) })
    )
    const w = new MeetingLogWriter(file, 20, () => 0, { maxRetryBufferBytes: 2 * lineBytes })
    w.logUpsert(seg('a', text))
    w.logUpsert(seg('b', text))
    await delay(60) // 失敗→2行が書き戻される
    w.logUpsert(seg('c', text))
    w.logUpsert(seg('d', text))
    await delay(60)
    mkdirSync(dir, { recursive: true })
    await w.close()
    const { events } = parseEventLines(readFileSync(file, 'utf8'))
    // 新しい側(c,d)が生き残り、古い側(a,b)から捨てられている
    expect(events.map((e) => (e.kind === 'upsert' ? e.segment.id : ''))).toEqual(['c', 'd'])
  })

  it('onWriteErrorは失敗episodeの初回だけ。回復後の再失敗でもう1回だけ呼ばれる', async () => {
    const errors: unknown[] = []
    const w = new MeetingLogWriter(file, 20, undefined, {
      onWriteError: (err) => errors.push(err)
    })
    w.logUpsert(seg('a', 'x'))
    await delay(60)
    expect(errors).toHaveLength(1)
    w.logUpsert(seg('b', 'y'))
    await delay(60) // 連続失敗では増えない
    expect(errors).toHaveLength(1)
    mkdirSync(dir, { recursive: true })
    await delay(60) // 回復して書けた=episode終了
    expect(existsSync(file)).toBe(true)
    rmSync(dir, { recursive: true, force: true }) // 再びディスク不能
    w.logUpsert(seg('c', 'z'))
    await delay(60)
    expect(errors).toHaveLength(2)
    mkdirSync(dir, { recursive: true })
    await w.close()
  })

  it('AudioLogWriterも同じ再試行機構を共有する(CORE-0: 同クラスの全箇所)', async () => {
    const audioFile = join(dir, 'audio.jsonl')
    const errors: unknown[] = []
    const w = new AudioLogWriter(audioFile, 20, undefined, {
      onWriteError: (err) => errors.push(err)
    })
    w.logChunkOpen({ path: 'audio/x.wav', channel: 'remote', startMs: 0, sampleRate: 16000 })
    await delay(60)
    expect(errors).toHaveLength(1)
    mkdirSync(dir, { recursive: true })
    await w.close()
    expect(parseAudioEventLines(readFileSync(audioFile, 'utf8')).events).toHaveLength(1)
  })
})

describe('S35-4 AudioLogWriter: audio.jsonl(音声チャンクのメタイベント)', () => {
  let base: string
  let file: string
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'jido-s35a-'))
    file = join(base, 'audio.jsonl')
  })
  afterEach(() => rmSync(base, { recursive: true, force: true }))

  it('chunk-open/close/purgedを追記し、fold結果がチャンク実像と一致する', async () => {
    const w = new AudioLogWriter(file, 10)
    w.logChunkOpen({ path: 'audio/remote.wav', channel: 'remote', startMs: 120.6, sampleRate: 16000 })
    w.logChunkClose('audio/remote.wav', 5000.4)
    w.logChunkOpen({ path: 'audio/mic.wav', channel: 'mic', startMs: 0, sampleRate: 16000 })
    w.logPurged('audio/remote.wav')
    await w.close()
    const { events, dropped } = parseAudioEventLines(readFileSync(file, 'utf8'))
    expect(dropped).toBe(0)
    // seqは会議内で明示的に単調増加(S35-2と同じ義務)
    expect(events.map((e) => e.seq)).toEqual([1, 2, 3, 4])
    const chunks = foldAudioChunks(events)
    const remote = chunks.find((c) => c.path === 'audio/remote.wav')
    expect(remote).toMatchObject({
      channel: 'remote',
      startMs: 121, // msへ丸める(S35-3: 会議相対ms)
      durationMs: 5000,
      closed: true,
      purged: true
    })
    const mic = chunks.find((c) => c.path === 'audio/mic.wav')
    expect(mic).toMatchObject({ closed: false, purged: false, durationMs: null })
  })

  it('close()は未flush分を書き切ってから解決する(open行のみ=中断検知が成立する)', async () => {
    const w = new AudioLogWriter(file, 60_000)
    w.logChunkOpen({ path: 'audio/ai-me-u1.wav', channel: 'ai', startMs: 10, sampleRate: 24000 })
    await w.close()
    const { events } = parseAudioEventLines(readFileSync(file, 'utf8'))
    expect(events).toHaveLength(1)
    expect(foldAudioChunks(events)[0].closed).toBe(false)
  })

  it('書き込み失敗でもclose()は解決する(録音メタの失敗で会議を止めない)', async () => {
    const w = new AudioLogWriter(join(base, 'no-such-dir', 'audio.jsonl'), 10)
    w.logChunkOpen({ path: 'audio/x.wav', channel: 'ai', startMs: 0, sampleRate: 24000 })
    await expect(w.close()).resolves.toBeUndefined()
  })
})
