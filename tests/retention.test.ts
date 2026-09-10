// S35-9: 保持ポリシー(サイズ表示・音声のみ削除・上限超過の自動削除)(docs/SPECS.md)
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { formatAudioBytes, selectAudioPrunableMeetings } from '@shared/retention'
import {
  isAudioProtected,
  meetingAudioBytes,
  purgeMeetingAudio,
  setAudioProtected,
  enforceAudioRetention,
  formatAudioRetentionOutcome
} from '../src/main/retention'
import {
  encodeEventLine,
  foldAudioChunks,
  foldSegments,
  parseAudioEventLines,
  parseEventLines,
  MEETING_LOG_VERSION
} from '@shared/meetingLog'

describe('S35-9 selectAudioPrunableMeetings: 上限超過分を古い順に選ぶ(保護は対象外)', () => {
  const m = (stamp: string, audioBytes: number, startedAtMs: number, audioProtected = false) => ({
    stamp,
    audioBytes,
    startedAtMs,
    audioProtected
  })

  it('上限内なら空', () => {
    expect(selectAudioPrunableMeetings([m('a', 500, 1), m('b', 400, 2)], 1000)).toEqual([])
  })

  it('超過したら古い会議の音声から、収まるまで選ぶ', () => {
    const list = [m('new', 600, 3), m('old', 600, 1), m('mid', 600, 2)]
    expect(selectAudioPrunableMeetings(list, 1300)).toEqual(['old'])
    expect(selectAudioPrunableMeetings(list, 700)).toEqual(['old', 'mid'])
  })

  it('audioProtected付きは飛ばして次に古いものを選ぶ(保護が上限より強い)', () => {
    const list = [m('old', 600, 1, true), m('mid', 600, 2), m('new', 600, 3)]
    expect(selectAudioPrunableMeetings(list, 1300)).toEqual(['mid'])
    // 保護だけで上限を超えていても、保護は絶対に選ばない
    expect(selectAudioPrunableMeetings([m('only', 9999, 1, true)], 100)).toEqual([])
  })

  it('音声ゼロの会議は選ばない(purge済みを再選定しない)', () => {
    expect(selectAudioPrunableMeetings([m('purged', 0, 1), m('b', 600, 2)], 100)).toEqual(['b'])
  })
})

describe('S35-9 formatAudioBytes: 一覧のサイズ表示', () => {
  it('MB未満/MB/GBを人間可読へ', () => {
    expect(formatAudioBytes(0)).toBe('')
    expect(formatAudioBytes(500 * 1024)).toBe('0.5MB')
    expect(formatAudioBytes(12 * 1024 * 1024)).toBe('12MB')
    expect(formatAudioBytes(2.5 * 1024 * 1024 * 1024)).toBe('2.5GB')
  })
})

describe('S35-9 main/retention: purge・保護印・上限執行(実fs)', () => {
  let base: string
  const dir = (stamp: string): string => join(base, stamp)

  const makeMeeting = (stamp: string, wavBytes: number[], segLines = ''): void => {
    const d = dir(stamp)
    mkdirSync(join(d, 'audio'), { recursive: true })
    let audioJsonl = ''
    wavBytes.forEach((bytes, i) => {
      const name = `remote-${i}.wav`
      writeFileSync(join(d, 'audio', name), Buffer.alloc(bytes))
      audioJsonl += encodeEventLine({
        v: MEETING_LOG_VERSION,
        seq: i * 2 + 1,
        at: i * 100,
        kind: 'chunk-open',
        chunk: { path: `audio/${name}`, channel: 'remote', startMs: i * 1000, sampleRate: 16000 }
      })
      audioJsonl += encodeEventLine({
        v: MEETING_LOG_VERSION,
        seq: i * 2 + 2,
        at: i * 100 + 50,
        kind: 'chunk-close',
        path: `audio/${name}`,
        durationMs: 1000
      })
    })
    writeFileSync(join(d, 'audio.jsonl'), audioJsonl)
    writeFileSync(
      join(d, 'segments.jsonl'),
      segLines ||
        encodeEventLine({
          v: MEETING_LOG_VERSION,
          seq: 1,
          at: 0,
          kind: 'upsert',
          segment: {
            id: 'a',
            speaker: 'S1',
            lang: 'zh',
            text: '第一句',
            isFinal: true,
            startMs: 0,
            endMs: 1000
          }
        })
    )
  }

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'jido-ret-'))
  })
  afterEach(() => rmSync(base, { recursive: true, force: true }))

  it('meetingAudioBytes: audio/*.wavの合計。フォルダ無しは0', () => {
    makeMeeting('meeting-20260816-120000', [1000, 500])
    expect(meetingAudioBytes(dir('meeting-20260816-120000'))).toBe(1500)
    expect(meetingAudioBytes(dir('no-such'))).toBe(0)
  })

  it('purgeMeetingAudio: WAVを消して文字を残し、purgedイベントを追記する(seq継続)', async () => {
    makeMeeting('meeting-20260816-120000', [1000, 500])
    const d = dir('meeting-20260816-120000')
    const removed: string[] = []
    await purgeMeetingAudio(d, async (p) => {
      removed.push(p)
      rmSync(p)
    })
    expect(removed).toHaveLength(2)
    expect(existsSync(join(d, 'audio', 'remote-0.wav'))).toBe(false)
    expect(existsSync(join(d, 'segments.jsonl'))).toBe(true) // 文字は残る
    const { events, dropped } = parseAudioEventLines(readFileSync(join(d, 'audio.jsonl'), 'utf8'))
    expect(dropped).toBe(0)
    const chunks = foldAudioChunks(events)
    expect(chunks.every((c) => c.purged)).toBe(true)
    // seqは既存の続きから単調増加(S35-2と同じ義務)
    const seqs = events.map((e) => e.seq)
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b))
    expect(new Set(seqs).size).toBe(seqs.length)
  })

  it('P13/A-13: 個別削除失敗のpathはpurgedへ進めず、残存pathとして返す', async () => {
    const d = dir('partial-failure')
    const audioDir = join(d, 'audio')
    mkdirSync(audioDir, { recursive: true })
    writeFileSync(join(audioDir, 'remote.wav'), Buffer.alloc(4))
    writeFileSync(join(audioDir, 'mic.wav'), Buffer.alloc(4))
    writeFileSync(join(d, 'audio.jsonl'), [
      encodeEventLine({ v: 1, seq: 1, at: 1, kind: 'chunk-open', chunk: { path: 'audio/remote.wav', channel: 'remote', startMs: 0, sampleRate: 16000 } }),
      encodeEventLine({ v: 1, seq: 2, at: 1, kind: 'chunk-close', path: 'audio/remote.wav', durationMs: 1 }),
      encodeEventLine({ v: 1, seq: 3, at: 1, kind: 'chunk-open', chunk: { path: 'audio/mic.wav', channel: 'mic', startMs: 0, sampleRate: 16000 } }),
      encodeEventLine({ v: 1, seq: 4, at: 1, kind: 'chunk-close', path: 'audio/mic.wav', durationMs: 1 })
    ].join(''))
    const result = await purgeMeetingAudio(d, async (path) => {
      if (path.endsWith('mic.wav')) throw new Error('busy')
      rmSync(path)
    })
    expect(result.failedPaths).toEqual(['audio/mic.wav'])
    expect(result.remainingPaths).toEqual(['audio/mic.wav'])
    expect(foldAudioChunks(parseAudioEventLines(readFileSync(join(d, 'audio.jsonl'), 'utf8')).events))
      .toEqual(expect.arrayContaining([
        expect.objectContaining({ path: 'audio/remote.wav', purged: true }),
        expect.objectContaining({ path: 'audio/mic.wav', purged: false })
      ]))
  })

  it('purge済みの再purgeは何もしない(purgedイベントを重ねない)', async () => {
    makeMeeting('meeting-20260816-120000', [1000])
    const d = dir('meeting-20260816-120000')
    await purgeMeetingAudio(d, async (p) => rmSync(p))
    const once = readFileSync(join(d, 'audio.jsonl'), 'utf8')
    await purgeMeetingAudio(d, async (p) => rmSync(p))
    expect(readFileSync(join(d, 'audio.jsonl'), 'utf8')).toBe(once)
  })

  it('S35-2: 自動保持と手動削除が重なってもpurgedのseqとpathを重複しない', async () => {
    const stamp = 'meeting-20260816-120000'
    makeMeeting(stamp, [1000])
    const d = dir(stamp)
    let entered!: () => void
    let resume!: () => void
    const deleting = new Promise<void>(resolve => { entered = resolve })
    const automatic = enforceAudioRetention(base, 0, async path => {
      entered()
      await new Promise<void>(resolve => { resume = resolve })
      rmSync(path, { force: true })
    })
    await deleting
    const manual = purgeMeetingAudio(d, async path => { rmSync(path, { force: true }) })
    resume()
    await Promise.all([automatic, manual])
    const parsed = parseAudioEventLines(readFileSync(join(d, 'audio.jsonl'), 'utf8'))
    expect(parsed.events.filter(event => event.kind === 'purged')).toHaveLength(1)
    expect(parsed.events.map(event => event.seq)).toEqual([1, 2, 3])
    expect(foldAudioChunks(parsed.events).every(chunk => chunk.purged)).toBe(true)
  })

  it('setAudioProtected/isAudioProtected: 保護印はsegments.jsonlのmetaイベント往復', async () => {
    makeMeeting('meeting-20260816-120000', [1000])
    const d = dir('meeting-20260816-120000')
    expect(isAudioProtected(d)).toBe(false)
    await setAudioProtected(d, true)
    expect(isAudioProtected(d)).toBe(true)
    await setAudioProtected(d, false)
    expect(isAudioProtected(d)).toBe(false)
    // metaイベントの追記でsegmentsが壊れていない+seq単調
    const parsed = parseEventLines(readFileSync(join(d, 'segments.jsonl'), 'utf8'))
    expect(parsed.dropped).toBe(0)
    expect(parsed.seqRegression).toBe(false)
    expect(foldSegments(parsed.events).segments).toHaveLength(1)
  })

  it('enforceAudioRetention: 上限超過で古い会議の音声だけ消す。保護付きは残す', async () => {
    makeMeeting('meeting-20260814-100000', [600]) // 最古(保護)
    makeMeeting('meeting-20260815-100000', [600]) // 次に古い→消える
    makeMeeting('meeting-20260816-100000', [600]) // 最新→残る
    await setAudioProtected(dir('meeting-20260814-100000'), true)
    const outcome = await enforceAudioRetention(base, 1300, async (p) => rmSync(p))
    expect(outcome).toEqual({
      purgedStamps: ['meeting-20260815-100000'],
      failedMeetings: []
    })
    expect(existsSync(join(dir('meeting-20260814-100000'), 'audio', 'remote-0.wav'))).toBe(true)
    expect(existsSync(join(dir('meeting-20260815-100000'), 'audio', 'remote-0.wav'))).toBe(false)
    expect(existsSync(join(dir('meeting-20260816-100000'), 'audio', 'remote-0.wav'))).toBe(true)
    // 文字・議事録は永久保存
    expect(existsSync(join(dir('meeting-20260815-100000'), 'segments.jsonl'))).toBe(true)
  })

  it.each(['next-meeting', 'next-file'] as const)('S35-9: 削除待ち中の保護を%sの破壊操作より前に読み直す', async (caseName) => {
    const firstStamp = 'meeting-20260814-100000'
    const secondStamp = 'meeting-20260815-100000'
    makeMeeting(firstStamp, caseName === 'next-file' ? [600, 400] : [600])
    if (caseName === 'next-meeting') makeMeeting(secondStamp, [400])
    let resume!: () => void
    let entered!: () => void
    const waiting = new Promise<void>(resolve => { entered = resolve })
    let calls = 0
    const pending = enforceAudioRetention(base, 0, async path => {
      if (calls++ === 0) {
        entered()
        await new Promise<void>(resolve => { resume = resolve })
      }
      rmSync(path)
    })
    await waiting
    const protectedStamp = caseName === 'next-file' ? firstStamp : secondStamp
    let protectionCommitted = false
    const protection = setAudioProtected(dir(protectedStamp), true).then(() => { protectionCommitted = true })
    await new Promise<void>(resolve => setImmediate(resolve))
    const committedBeforeUnlinkFinished = protectionCommitted
    resume()
    await protection
    expect(isAudioProtected(dir(protectedStamp))).toBe(true)
    const outcome = await pending
    if (caseName === 'next-file') expect(committedBeforeUnlinkFinished).toBe(false)
    const remaining = caseName === 'next-file' ? 'remote-1.wav' : 'remote-0.wav'
    expect(existsSync(join(dir(protectedStamp), 'audio', remaining))).toBe(true)
    expect(outcome.failedMeetings).toEqual([])
    expect(outcome.purgedStamps).not.toContain(protectedStamp)
  })

  it('enforceAudioRetention: 上限内なら何もしない', async () => {
    makeMeeting('meeting-20260816-100000', [600])
    const outcome = await enforceAudioRetention(base, 10_000, async (p) => rmSync(p))
    expect(outcome).toEqual({ purgedStamps: [], failedMeetings: [] })
    expect(formatAudioRetentionOutcome(outcome)).toBeNull()
  })

  it('S2: unlink失敗を成功件数に含めず、残存WAVを次回の削除で再試行できる', async () => {
    const stamp = 'meeting-20260815-100000'
    makeMeeting(stamp, [600, 400])
    const first = await enforceAudioRetention(base, 0, async (path) => {
      if (path.endsWith('remote-1.wav')) throw new Error('busy')
      rmSync(path)
    })

    expect(first).toEqual({
      purgedStamps: [],
      failedMeetings: [{
        stamp,
        failedPaths: ['audio/remote-1.wav'],
        remainingPaths: ['audio/remote-1.wav']
      }]
    })
    expect(existsSync(join(dir(stamp), 'audio', 'remote-1.wav'))).toBe(true)
    expect(formatAudioRetentionOutcome(first)).toBe(
      '古い会議1件の録音を削除できず、WAVが残っています。履歴の「録音のみ削除」から再試行できます。'
    )

    const retry = await enforceAudioRetention(base, 0, async (path) => rmSync(path))
    expect(retry).toEqual({ purgedStamps: [stamp], failedMeetings: [] })
    expect(existsSync(join(dir(stamp), 'audio', 'remote-1.wav'))).toBe(false)
    expect(formatAudioRetentionOutcome(retry)).toBe(
      '録音の合計が上限を超えたため、古い会議1件の音声を削除しました(文字・議事録は残っています)'
    )
  })
})
