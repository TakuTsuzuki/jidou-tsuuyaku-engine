import { whisperConfig } from '../experimental/whisper/config'
/**
 * S16系の実地デバッグ用: 録音済みマイクWAV(16k mono PCM16)を同時通訳S-Tレーン相当の
 * テキスト経路(StreamingWhisperSession→SourceTracker)へオフライン再生する再現ハーネス。
 *
 * 用途(2026-08-11 実地調査): liveレーンのsourceコミットが数秒分まるごと欠落する欠陥の
 * 切り分け。STT+コミット層単体で欠落が再現するか(=テキスト層の欠陥)、しないか
 * (=上位のセッションライフサイクルの欠陥)を判定する。
 *
 * --teardown-at <sec> --gap <sec> を渡すと、その時点でSourceTrackerを破棄し、
 * gap秒ぶんの音声を捨ててから新しいSourceTrackerで再開する(live.tsの
 * 「非fatalエラー→セッション破棄→2秒reconnect」経路の模擬)。
 *
 * 実行例:
 *   tsx scripts/simul-replay.ts "$HOME/Library/Application Support/自動通訳くん/debug/dbg-mic-meeting-20260811-083531.wav"
 *   tsx scripts/simul-replay.ts <wav> --teardown-at 31.5 --gap 3.5
 *
 * 注意: devアプリ稼働中でも安全なよう、whisper-serverは別ポート(18178/18179)で起動する。
 */
import { readFileSync } from 'node:fs'
import { LocalWhisperStt } from '../experimental/whisper/localWhisper'
import { stopAllServers } from '../experimental/whisper/serverPool'
import { SourceTracker } from '../src/main/pipeline/simul/SourceTracker'
import { config } from '../src/main/config'
import type { Lang } from '../src/shared/types'

const FRAME_MS = 20
const SAMPLE_RATE = 16_000
const FRAME_BYTES = (SAMPLE_RATE / 1000) * FRAME_MS * 2

function parseArgs(): { wavPath: string; teardownAtSec: number | null; gapSec: number; lang: Lang } {
  const args = process.argv.slice(2)
  let wavPath = ''
  let teardownAtSec: number | null = null
  let gapSec = 3.5
  let lang: Lang = 'ja'
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--teardown-at') teardownAtSec = Number(args[++i])
    else if (args[i] === '--gap') gapSec = Number(args[++i])
    else if (args[i] === '--lang') lang = args[++i] as Lang
    else wavPath = args[i]
  }
  if (!wavPath) {
    console.error('usage: tsx scripts/simul-replay.ts <wav16k-mono> [--teardown-at sec] [--gap sec] [--lang ja]')
    process.exit(2)
  }
  return { wavPath, teardownAtSec, gapSec, lang }
}

/** 最小WAVパーサ: fmt検証+dataチャンク位置 */
function readWavPcm(path: string): Buffer {
  const buf = readFileSync(path)
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('WAVではありません')
  }
  let off = 12
  let pcm: Buffer | null = null
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4)
    const size = buf.readUInt32LE(off + 4)
    if (id === 'fmt ') {
      const rate = buf.readUInt32LE(off + 12)
      const ch = buf.readUInt16LE(off + 10)
      if (rate !== SAMPLE_RATE || ch !== 1) throw new Error(`16k monoではありません: ${rate}Hz ${ch}ch`)
    } else if (id === 'data') {
      pcm = buf.subarray(off + 8, off + 8 + size)
    }
    off += 8 + size + (size % 2)
  }
  if (!pcm) throw new Error('dataチャンクがありません')
  return pcm
}

async function main(): Promise<void> {
  const { wavPath, teardownAtSec, gapSec, lang } = parseArgs()
  const pcm = readFileSyncSafe(wavPath)
  const totalSec = pcm.length / 2 / SAMPLE_RATE
  console.log(`[replay] ${wavPath} (${totalSec.toFixed(1)}s)` +
    (teardownAtSec !== null ? ` teardown@${teardownAtSec}s gap=${gapSec}s` : ''))

  const stt = new LocalWhisperStt({
    ...whisperConfig,
    partialIntervalMs: 300,
    // devアプリ(8178/8179)と衝突しない専用ポート
    ports: { remote: 18_178, my: 18_179 }
  })

  const t0 = Date.now()
  const stamp = (): string => `[+${((Date.now() - t0) / 1000).toFixed(2)}s]`
  let committedAll = ''
  let trackerGen = 0

  const makeTracker = (): SourceTracker =>
    new SourceTracker(stt, config.speak.simul.commit, {
      onCommitDelta: (delta) => {
        committedAll += delta
        console.log(`${stamp()} commit(g${trackerGen}): ${JSON.stringify(delta)}`)
      },
      onUtteranceFinal: () => console.log(`${stamp()} utteranceFinal(g${trackerGen})`),
      onError: (err) => console.log(`${stamp()} ERROR(g${trackerGen}): ${err.message}`)
    }, lang)

  let tracker = makeTracker()
  // サーバ起動を待つ(SourceTrackerは内部でstartするが、投入前にウォームアップして
  // 冒頭フレームのキュー滞留を避ける=実機のlive開始状態に揃える)
  await new Promise((r) => setTimeout(r, 100))

  let teardownDone = teardownAtSec === null
  for (let frame = 0; frame * FRAME_BYTES < pcm.length; frame++) {
    const atSec = (frame * FRAME_MS) / 1000
    if (!teardownDone && teardownAtSec !== null && atSec >= teardownAtSec) {
      teardownDone = true
      console.log(`${stamp()} === teardown(模擬: 非fatalエラーでのセッション破棄) ===`)
      tracker.close()
      // gap秒: VoiceAgent停止相当=音声を捨てる(フレームを進める)
      frame += Math.floor((gapSec * 1000) / FRAME_MS)
      trackerGen++
      tracker = makeTracker()
      console.log(`${stamp()} === 再接続(g${trackerGen}) ===`)
    }
    tracker.sendAudio(pcm.subarray(frame * FRAME_BYTES, (frame + 1) * FRAME_BYTES))
    await new Promise((r) => setTimeout(r, FRAME_MS)) // 実時間ペース(VAD/partial周期の忠実性)
  }
  // 末尾の発話をfinalさせる猶予
  await new Promise((r) => setTimeout(r, 3000))
  tracker.close()
  stopAllServers()

  console.log('\n===== committed source (全量) =====')
  console.log(committedAll)
  process.exit(0)
}

function readFileSyncSafe(path: string): Buffer {
  try {
    return readWavPcm(path)
  } catch (err) {
    console.error(`WAV読込失敗: ${(err as Error).message}`)
    process.exit(2)
  }
}

void main()
