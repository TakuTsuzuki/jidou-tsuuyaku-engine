/**
 * T21: 実録音での話者埋め込み類似度の実測(S10チューニング)。
 * 実会話の同一話者区間から2秒窓を切り出して相互類似度を測り、
 * `similarThreshold` が実データで過分割(S?多発)を起こしていないかを確認する。
 * 対照として合成別話者(Kyoko)とのクロス類似度も出す。
 *
 * 実行: npx tsx scripts/experiments/diarize-real-check.ts [wavパス] [開始秒] [終了秒]
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { config } from '../../src/main/config'
import { cosineSimilarity } from '../../src/main/pipeline/diarize/cluster'
import { EmbedClient } from '../../src/main/pipeline/diarize/embedClient'

const execFileAsync = promisify(execFile)

function readWavPcm(path: string): Int16Array {
  const buf = readFileSync(path)
  let offset = 12
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4)
    const size = buf.readUInt32LE(offset + 4)
    if (id === 'data') {
      const usable = Math.min(size, buf.length - offset - 8)
      return new Int16Array(buf.buffer.slice(buf.byteOffset + offset + 8, buf.byteOffset + offset + 8 + usable))
    }
    offset += 8 + size + (size % 2)
  }
  throw new Error(`no data chunk: ${path}`)
}

function rms(win: Int16Array): number {
  let s = 0
  for (let i = 0; i < win.length; i++) s += (win[i] / 32768) ** 2
  return Math.sqrt(s / win.length)
}

function voicedWindows(pcm: Int16Array, startSec: number, endSec: number, winSec = 2): Buffer[] {
  const out: Buffer[] = []
  const sr = 16000
  for (let t = startSec; t + winSec <= endSec; t += winSec) {
    const w = pcm.subarray(t * sr, (t + winSec) * sr)
    if (rms(w) >= 0.01) out.push(Buffer.from(w.buffer, w.byteOffset, w.byteLength))
  }
  return out
}

function stats(xs: number[]): string {
  if (xs.length === 0) return 'n=0'
  const sorted = [...xs].sort((a, b) => a - b)
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length
  const p = (q: number): number => sorted[Math.min(sorted.length - 1, Math.floor(xs.length * q))]
  return `n=${xs.length} mean=${mean.toFixed(3)} min=${sorted[0].toFixed(3)} p10=${p(0.1).toFixed(3)} max=${sorted[sorted.length - 1].toFixed(3)}`
}

async function main(): Promise<void> {
  const wav =
    process.argv[2] ??
    join(homedir(), 'Library/Application Support/自動通訳くん/recordings/meeting-20260806-220132.wav')
  const startSec = Number(process.argv[3] ?? 30)
  const endSec = Number(process.argv[4] ?? 72)

  const realWins = voicedWindows(readWavPcm(wav), startSec, endSec)

  const aiff = join(tmpdir(), 't21-kyoko.aiff')
  const synWav = join(tmpdir(), 't21-kyoko.wav')
  await execFileAsync('/usr/bin/say', ['-v', 'Kyoko', '-o', aiff, '会議の議題と予算の配分について、順番に確認していきましょう。今日はよろしくお願いします。続けて、来月の予定も見ておきます。'])
  await execFileAsync('/usr/bin/afconvert', ['--no-filler', '-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', aiff, synWav])
  const synPcm = readWavPcm(synWav)
  const synWins = voicedWindows(synPcm, 0, Math.floor(synPcm.length / 16000))

  const client = new EmbedClient({
    helper: config.diarize.helper,
    modelPath: config.diarize.modelPath,
    timeoutMs: config.diarize.embedTimeoutMs
  })
  try {
    const embedAll = async (wins: Buffer[]): Promise<number[][]> => {
      const out: number[][] = []
      for (const w of wins) {
        const e = await client.embed(w)
        if (e) out.push(e)
      }
      return out
    }
    const realEmb = await embedAll(realWins)
    const synEmb = await embedAll(synWins)

    const within: number[] = []
    for (let i = 0; i < realEmb.length; i++)
      for (let j = i + 1; j < realEmb.length; j++)
        within.push(cosineSimilarity(realEmb[i], realEmb[j]))
    const cross: number[] = []
    for (const a of realEmb) for (const b of synEmb) cross.push(cosineSimilarity(a, b))

    console.log(`対象: ${wav} ${startSec}-${endSec}s`)
    console.log('実録音 同一話者内類似度:', stats(within))
    console.log('実録音 vs 合成別話者   :', stats(cross))
    console.log(`現行 similarThreshold=${config.diarize.similarThreshold} margin=${config.diarize.margin}`)
  } finally {
    await client.close()
  }
  process.exit(0)
}

void main().catch((err) => {
  console.error((err as Error).message)
  process.exit(1)
})
