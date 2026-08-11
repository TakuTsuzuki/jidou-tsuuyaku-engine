/**
 * S17-1 / CORE-2 / AP-05: 入力ゲートが**時間軸を維持する**ことの実バイナリ検証。
 *
 * 旧SilenceGateは無音区間のフレームを**捨てて**いたため、時間軸が縮んで
 * 「相手には完全無音」「発話が詰まる」事故になった(AP-05)。現行の`audio-feed`は
 * ゲート閉時に**同じ長さのゼロを出す**設計で、これが守られている限り時間軸は縮まない。
 *
 * この性質は Swift 側にあり TS のユニットテストからは触れないため、
 * 実バイナリ+実デバイスの結合スモークとして検証する
 * (`npm test` はチェックアウトしただけで通ること=AP-18 を守るため、ここに置く)。
 *
 * 実行: npx tsx scripts/experiments/gate-timeaxis-smoke.ts
 */
import { spawn } from 'node:child_process'
import { join, resolve } from 'node:path'
import { resolveScriptVirtualMic } from '../lib/virtualMic'

const root = resolve(__dirname, '../..')
const feed = join(root, 'vendor/bin/audio-feed')
const device = resolveScriptVirtualMic(root)
/** 24kHz PCM16 mono。1秒 = 48000バイト */
const BYTES_PER_SEC = 24_000 * 2
const DURATION_MS = 1_500

interface Result {
  bytes: number
  nonZeroSamples: number
  maxAbs: number
}

async function capture(gate: string): Promise<Result> {
  return new Promise<Result>((resolveResult, reject) => {
    const child = spawn(feed, [device, '1', gate, '0'], { stdio: ['pipe', 'pipe', 'pipe'] })
    const chunks: Buffer[] = []
    child.stdout.on('data', (c: Buffer) => chunks.push(c))
    child.on('error', reject)
    setTimeout(() => {
      child.kill('SIGTERM')
      const buf = Buffer.concat(chunks)
      let nonZero = 0
      let maxAbs = 0
      for (let i = 0; i + 1 < buf.length; i += 2) {
        const v = buf.readInt16LE(i)
        if (v !== 0) nonZero += 1
        maxAbs = Math.max(maxAbs, Math.abs(v))
      }
      resolveResult({ bytes: buf.length, nonZeroSamples: nonZero, maxAbs })
    }, DURATION_MS)
  })
}

function report(label: string, r: Result): boolean {
  const expected = (BYTES_PER_SEC * DURATION_MS) / 1000
  // 起動待ちとSIGTERMの端数があるので幅を持たせる(半分未満なら明確に破綻)
  const ratio = r.bytes / expected
  const ok = ratio >= 0.5
  console.log(
    `${ok ? '✅' : '❌'} ${label}: ${r.bytes}バイト (期待≈${expected} / 実測比 ${(ratio * 100).toFixed(0)}%) ` +
      `非ゼロ標本=${r.nonZeroSamples} 最大振幅=${r.maxAbs}`
  )
  return ok
}

async function main(): Promise<void> {
  console.log(`[gate] device=${device} / ${DURATION_MS}ms × 2条件`)
  // ゲート無効: 素通し(基準)
  const open = await capture('0')
  // ゲート有効かつ無音入力: **閉じてもゼロが同尺で出続ける**ことが要件
  const closed = await capture('0.05')

  const okOpen = report('ゲート無効(基準)', open)
  const okClosed = report('ゲート有効・無音入力', closed)

  // CORE-2: 閉時にフレームを捨てていないこと(=出力量が基準から大きく減らない)
  const kept = closed.bytes >= open.bytes * 0.5
  console.log(
    `${kept ? '✅' : '❌'} 時間軸維持: ゲート閉でも出力量が保たれる ` +
      `(閉/開 = ${(closed.bytes / Math.max(open.bytes, 1)).toFixed(2)})`
  )

  if (!okOpen || !okClosed || !kept) {
    console.error('\n❌ ゲートが時間軸を縮めています(AP-05の再発)')
    process.exit(1)
  }
  console.log('\n✅ 入力ゲートは時間軸を維持しています(CORE-2)')
  process.exit(0)
}

void main().catch((err) => {
  console.error(`gate smoke failed: ${(err as Error).message}`)
  process.exit(1)
})
