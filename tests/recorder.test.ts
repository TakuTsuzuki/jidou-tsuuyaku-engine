// S6-10 / R18: 会議音声の録音保存(docs/SPECS.md)
import { describe, expect, it } from 'vitest'
import { buildWavHeader } from '@shared/wav'
import { selectPrunable, shouldPatchHeader } from '../src/main/pipeline/capture/recorder'

describe('S6-10 shouldPatchHeader: WAVヘッダを5秒ごとに更新', () => {
  it('5秒未満では更新せず、境界を含む5秒以上で更新する', () => {
    expect(shouldPatchHeader(1_000, 5_999)).toBe(false)
    expect(shouldPatchHeader(1_000, 6_000)).toBe(true)
    expect(shouldPatchHeader(1_000, 7_000)).toBe(true)
  })
})

describe('R18 buildWavHeader: WAVヘッダ(PCM16 mono)', () => {
  it('RIFF/dataサイズとフォーマットが正しい', () => {
    const h = buildWavHeader(32000, 16000)
    expect(h.length).toBe(44)
    expect(h.toString('ascii', 0, 4)).toBe('RIFF')
    expect(h.readUInt32LE(4)).toBe(36 + 32000)
    expect(h.toString('ascii', 8, 12)).toBe('WAVE')
    expect(h.readUInt16LE(20)).toBe(1) // PCM
    expect(h.readUInt16LE(22)).toBe(1) // mono
    expect(h.readUInt32LE(24)).toBe(16000)
    expect(h.readUInt32LE(28)).toBe(32000) // byte rate = 16k*2
    expect(h.readUInt32LE(40)).toBe(32000) // data size
  })
})

describe('R18 selectPrunable: 上限超過分を古い順に削除', () => {
  const f = (path: string, bytes: number, mtimeMs: number) => ({ path, bytes, mtimeMs })

  it('上限内なら何も削除しない', () => {
    expect(selectPrunable([f('a', 400, 1), f('b', 500, 2)], 1000)).toEqual([])
  })

  it('超過したら古いものから順に、収まるまで削除', () => {
    const files = [f('new', 600, 3), f('old', 600, 1), f('mid', 600, 2)]
    expect(selectPrunable(files, 1300)).toEqual(['old'])
    expect(selectPrunable(files, 700)).toEqual(['old', 'mid'])
  })

  it('入力順に依存しない(mtimeでソート)', () => {
    expect(selectPrunable([f('b', 500, 2), f('a', 600, 1)], 600)).toEqual(['a'])
  })
})

describe('S6-10 MeetingRecorder: 実ファイルへの録音・ローテーション・掃除(結合)', () => {
  it('push→stopで有効なWAVが残り、途中でもヘッダがpatchされる', async () => {
    const { mkdtempSync, readdirSync, readFileSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { MeetingRecorder } = await import('../src/main/pipeline/capture/recorder')
    const { wavDurationMs } = await import('@shared/wav')

    const dir = mkdtempSync(join(tmpdir(), 'recorder-test-'))
    const recorder = new MeetingRecorder(
      dir,
      { maxTotalBytes: 1024 * 1024, chunkMs: 60_000, sampleRate: 16_000 },
      'meeting-test'
    )
    recorder.push(Buffer.alloc(16_000 * 2)) // 1秒
    recorder.push(Buffer.alloc(8_000 * 2)) // 0.5秒
    await recorder.stop() // S6-10改: 非同期キューのflushを待ってから検証

    const files = readdirSync(dir)
    expect(files).toEqual(['meeting-test.wav'])
    const wav = readFileSync(join(dir, files[0]))
    expect(wavDurationMs(wav)).toBe(1500) // stop時にRIFF/dataサイズが確定している
  })

  it('chunkMs超過で新チャンクへローテーションし、旧チャンクも有効なWAVで閉じる', async () => {
    const { mkdtempSync, readdirSync, readFileSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { MeetingRecorder } = await import('../src/main/pipeline/capture/recorder')
    const { wavDurationMs } = await import('@shared/wav')
    const { vi } = await import('vitest')

    vi.useFakeTimers()
    try {
      const dir = mkdtempSync(join(tmpdir(), 'recorder-test-'))
      const recorder = new MeetingRecorder(
        dir,
        { maxTotalBytes: 1024 * 1024, chunkMs: 10_000, sampleRate: 16_000 },
        'meeting-test'
      )
      recorder.push(Buffer.alloc(16_000 * 2))
      vi.advanceTimersByTime(11_000)
      recorder.push(Buffer.alloc(16_000 * 2)) // ローテーション発生
      await recorder.stop()

      const files = readdirSync(dir).sort()
      expect(files).toEqual(['meeting-test-part02.wav', 'meeting-test.wav'])
      for (const f of files) {
        expect(wavDurationMs(readFileSync(join(dir, f)))).toBe(1000)
      }
    } finally {
      vi.useRealTimers()
    }
  })

  it('合計が上限を超えたら古いWAVを削除し、書き込み中ファイルは残す', async () => {
    const { mkdtempSync, readdirSync, utimesSync, writeFileSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { MeetingRecorder } = await import('../src/main/pipeline/capture/recorder')

    const dir = mkdtempSync(join(tmpdir(), 'recorder-test-'))
    const oldWav = join(dir, 'meeting-old.wav')
    writeFileSync(oldWav, Buffer.alloc(500))
    utimesSync(oldWav, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000))

    const recorder = new MeetingRecorder(
      dir,
      { maxTotalBytes: 400, chunkMs: 60_000, sampleRate: 16_000 },
      'meeting-current'
    )
    recorder.push(Buffer.alloc(100)) // rotate時にprune実行
    await recorder.stop()

    const files = readdirSync(dir)
    expect(files).toContain('meeting-current.wav')
    expect(files).not.toContain('meeting-old.wav')
  })
})

describe('S35-8 MeetingRecorder: チャンクフック(会議フォルダ録音のaudio.jsonl連携)', () => {
  it('open/closeフックがチャンクのパスと実尺を通知する(ローテーション込み)', async () => {
    const { mkdtempSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { MeetingRecorder } = await import('../src/main/pipeline/capture/recorder')
    const { vi } = await import('vitest')

    vi.useFakeTimers()
    try {
      const dir = mkdtempSync(join(tmpdir(), 'recorder-hook-'))
      const opened: Array<{ path: string; atMs: number }> = []
      const closed: Array<{ path: string; durationMs: number }> = []
      const recorder = new MeetingRecorder(
        dir,
        { maxTotalBytes: Infinity, chunkMs: 10_000, sampleRate: 16_000 },
        'remote',
        {
          onChunkOpen: (path, atMs) => opened.push({ path, atMs }),
          onChunkClose: (path, durationMs) => closed.push({ path, durationMs })
        }
      )
      const t0 = Date.now()
      recorder.push(Buffer.alloc(16_000 * 2)) // 1秒分
      vi.advanceTimersByTime(11_000)
      recorder.push(Buffer.alloc(8_000 * 2)) // ローテーション→0.5秒分
      await recorder.stop()

      expect(opened.map((o) => o.path)).toEqual([
        join(dir, 'remote.wav'),
        join(dir, 'remote-part02.wav')
      ])
      // atMsはチャンク先頭フレームの押し込み時刻(壁時計)
      expect(opened[0].atMs).toBe(t0)
      expect(closed).toEqual([
        { path: join(dir, 'remote.wav'), durationMs: 1000 },
        { path: join(dir, 'remote-part02.wav'), durationMs: 500 }
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  it('maxDriftMs: 供給途絶(単発)で新チャンクへ切り実時刻へ再アンカーする(S35-4)', async () => {
    const { mkdtempSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { MeetingRecorder } = await import('../src/main/pipeline/capture/recorder')
    const { vi } = await import('vitest')

    vi.useFakeTimers()
    try {
      const dir = mkdtempSync(join(tmpdir(), 'recorder-gap-'))
      const opened: Array<{ path: string; atMs: number }> = []
      const closed: Array<{ path: string; durationMs: number }> = []
      const recorder = new MeetingRecorder(
        dir,
        { maxTotalBytes: Infinity, chunkMs: 600_000, sampleRate: 16_000, maxDriftMs: 500 },
        'mic',
        {
          onChunkOpen: (path, atMs) => opened.push({ path, atMs }),
          onChunkClose: (path, durationMs) => closed.push({ path, durationMs })
        }
      )
      recorder.push(Buffer.alloc(16_000 * 2)) // 1秒分
      vi.advanceTimersByTime(1_000)
      recorder.push(Buffer.alloc(16_000 * 2)) // 連続供給(実時間どおり)=同一チャンク
      const gapStart = Date.now()
      vi.advanceTimersByTime(10_000) // 供給途絶(live中のmic等)
      recorder.push(Buffer.alloc(8_000 * 2))
      await recorder.stop()

      expect(opened.map((o) => o.path)).toEqual([join(dir, 'mic.wav'), join(dir, 'mic-part02.wav')])
      // 新チャンクのstartMsは途絶後の実時刻へ再アンカーされる(詰めて書かない)
      expect(opened[1].atMs).toBe(gapStart + 10_000)
      expect(closed).toEqual([
        { path: join(dir, 'mic.wav'), durationMs: 2000 },
        { path: join(dir, 'mic-part02.wav'), durationMs: 500 }
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  it('maxDriftMs: 閾値未満の途絶でも累積ドリフトが超えたら切る(DBレビュー指摘の累積クラス)', async () => {
    const { mkdtempSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { MeetingRecorder } = await import('../src/main/pipeline/capture/recorder')
    const { vi } = await import('vitest')

    vi.useFakeTimers()
    try {
      const dir = mkdtempSync(join(tmpdir(), 'recorder-drift-'))
      const opened: string[] = []
      const recorder = new MeetingRecorder(
        dir,
        { maxTotalBytes: Infinity, chunkMs: 600_000, sampleRate: 16_000, maxDriftMs: 500 },
        'ai-live01',
        { onChunkOpen: (path) => opened.push(path) }
      )
      // 100ms分の音声を400msおきに供給=1回の途絶(300ms)は閾値未満だが累積する
      for (let i = 0; i < 5; i++) {
        recorder.push(Buffer.alloc(1_600 * 2)) // 100ms @16k
        vi.advanceTimersByTime(400)
      }
      await recorder.stop()
      // 累積ドリフト(+300ms/回)が500msを超えた時点で新チャンクへ
      expect(opened.length).toBeGreaterThanOrEqual(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('maxDriftMs: 実時間より速い供給(liveバースト先行)は切らない(再生連続=写像は正しい)', async () => {
    const { mkdtempSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { MeetingRecorder } = await import('../src/main/pipeline/capture/recorder')
    const { vi } = await import('vitest')

    vi.useFakeTimers()
    try {
      const dir = mkdtempSync(join(tmpdir(), 'recorder-burst-'))
      const opened: string[] = []
      const recorder = new MeetingRecorder(
        dir,
        { maxTotalBytes: Infinity, chunkMs: 600_000, sampleRate: 16_000, maxDriftMs: 500 },
        'ai-live01',
        { onChunkOpen: (path) => opened.push(path) }
      )
      recorder.push(Buffer.alloc(16_000 * 2 * 5)) // 5秒分が即時到着(先行バッファ)
      vi.advanceTimersByTime(1_500) // 1.5秒の供給途絶——ただし再生側はまだ3.5秒分持っている
      recorder.push(Buffer.alloc(16_000 * 2)) // 続きの1秒分
      await recorder.stop()
      // 壁時計(1.5s)が書き込み済み音声尺(5s)を追い越していない=再生は連続=切らない
      expect(opened).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('maxTotalBytes=Infinityは掃除しない(会議フォルダ内の他chファイルを消さない安全機構)', async () => {
    const { mkdtempSync, readdirSync, utimesSync, writeFileSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { MeetingRecorder } = await import('../src/main/pipeline/capture/recorder')

    const dir = mkdtempSync(join(tmpdir(), 'recorder-nopurge-'))
    // 他chの録音ファイルを模した既存WAV(mtimeを古くして削除候補の先頭にする)
    const otherCh = join(dir, 'mic.wav')
    writeFileSync(otherCh, Buffer.alloc(500))
    utimesSync(otherCh, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000))

    const recorder = new MeetingRecorder(
      dir,
      { maxTotalBytes: Infinity, chunkMs: 60_000, sampleRate: 16_000 },
      'remote'
    )
    recorder.push(Buffer.alloc(100))
    await recorder.stop()

    expect(readdirSync(dir)).toContain('mic.wav')
  })
})

describe('S52-15 MeetingRecorder: 書き込み失敗でbrokenへ遷移した瞬間にonBrokenを1回だけ呼ぶ', () => {
  it('open失敗(書込不能ディレクトリ)でonBrokenが1回だけ呼ばれ、以後のpushは沈黙する', async () => {
    const { mkdtempSync, chmodSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { MeetingRecorder } = await import('../src/main/pipeline/capture/recorder')

    const dir = mkdtempSync(join(tmpdir(), 'recorder-broken-'))
    const errors: unknown[] = []
    const recorder = new MeetingRecorder(
      dir,
      { maxTotalBytes: Infinity, chunkMs: 60_000, sampleRate: 16_000 },
      'mic',
      { onBroken: (error) => errors.push(error) }
    )
    chmodSync(dir, 0o500) // 以後のWAV openを失敗させる
    try {
      recorder.push(Buffer.alloc(1600))
      recorder.push(Buffer.alloc(1600))
      await recorder.stop()
    } finally {
      chmodSync(dir, 0o700)
    }
    expect(errors).toHaveLength(1)
  })
})
