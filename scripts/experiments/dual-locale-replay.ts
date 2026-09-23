/**
 * S62-5 experiment: replay 16 kHz PCM16 through the product AppleSpeechStt session in real
 * time, with or without a secondary locale, and report which language each final took.
 *
 *   tsx scripts/experiments/dual-locale-replay.ts <pcm|wav> <primary> [secondary] [--redact] [--out file]
 *
 * --redact keeps text in memory only (owner corpus): prints counts, script classes, latency.
 * The helper is compiled into the OS temp directory; vendor/bin is not touched.
 */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import childProcess from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { AppleSpeechStt } from '../../src/main/pipeline/stt/appleSpeech'
import type { SttEvent } from '../../src/main/pipeline/stt/SttProvider'

const args = process.argv.slice(2)
const flag = (name: string): boolean => args.includes(name)
const value = (name: string): string | undefined => {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : undefined
}
const positional = args.filter((arg, index) => !arg.startsWith('--') && !['--out', '--trace'].includes(args[index - 1]))
const [input, primary, secondary] = positional
const redact = flag('--redact')

function scriptClass(text: string): { cjk: number; latin: number } {
  return {
    cjk: (text.match(/[぀-ヿ㐀-鿿]/g) ?? []).length,
    latin: (text.match(/[A-Za-z]/g) ?? []).length
  }
}

// --trace <file>: tee raw helper NDJSON and control writes (never with --redact on owner audio).
const trace = value('--trace')
if (trace && !redact) {
  const original = childProcess.spawn
  ;(childProcess as { spawn: typeof original }).spawn = ((...spawnArgs: Parameters<typeof original>) => {
    const child = original(...spawnArgs)
    // 受け取り時刻つきで記録する(判定部をオフラインで同じ時刻に再生するため)
    let pending = ''
    child.stdout?.on('data', (chunk: Buffer) => {
      pending += chunk.toString()
      const lines = pending.split('\n')
      pending = lines.pop() ?? ''
      for (const line of lines) if (line.trim()) appendFileSync(trace, `${JSON.stringify({ wallMs: Date.now(), line })}\n`)
    })
    const control = (child.stdio as unknown as Array<NodeJS.WritableStream | null>)[3]
    if (control) {
      const write = control.write.bind(control)
      control.write = ((data: string, ...rest: unknown[]) => {
        appendFileSync(trace, `>>CONTROL ${data}`)
        return (write as (...a: unknown[]) => boolean)(data, ...rest)
      }) as typeof control.write
    }
    return child
  }) as typeof original
}

async function main(): Promise<void> {
  const raw = readFileSync(resolve(input))
  const pcm = raw.subarray(0, 4).toString() === 'RIFF' ? raw.subarray(44) : raw
  const helperDir = join(tmpdir(), 'jido-dual-locale-replay')
  mkdirSync(helperDir, { recursive: true })
  const stt = new AppleSpeechStt({
    helperSrc: resolve('scripts/stt-apple.swift'),
    helperBin: join(helperDir, 'stt-apple'),
    label: 'experiment',
    locales: { en: 'en-US', ja: 'ja-JP' },
    readyTimeoutMs: 60_000,
    probeTimeoutMs: 60_000,
    assetTimeoutMs: 60_000,
    isPackaged: false
  })
  const finals: Array<SttEvent & { wallMs: number }> = []
  // 行ごとの初出時刻(速報を含む)。Listenと同じく同じIDの確定が速報を置き換え、空の確定は行を消す。
  const firstSeenWall = new Map<string, number>()
  let retracted = 0
  const shown: Array<{ lang?: string; startMs: number; endMs?: number; wallMs: number }> = []
  let started = 0
  const session = await stt.start({
    language: primary as never,
    ...(secondary ? { secondaryLanguage: secondary as never, showSecondaryDrafts: !flag('--no-drafts') } : {}),
    sampleRate: 16_000,
    onEvent: event => {
      const wallMs = Date.now() - started
      if (event.text.trim() && !firstSeenWall.has(event.utteranceId)) firstSeenWall.set(event.utteranceId, wallMs)
      if (event.text.trim()) shown.push({ lang: event.lang, startMs: event.startMs, endMs: event.endMs, wallMs })
      if (!event.isFinal) return
      if (!event.text.trim()) { if (firstSeenWall.has(event.utteranceId)) retracted++; return }
      finals.push({ ...event, wallMs })
    },
    onError: error => console.error(`session error: ${error.message}`)
  })
  started = Date.now()
  const chunk = 1_600 // 50 ms
  for (let offset = 0; offset < pcm.length; offset += chunk) {
    session.sendAudio(Buffer.from(pcm.subarray(offset, offset + chunk)))
    const due = started + ((offset + chunk) / 32)
    await new Promise(done => setTimeout(done, Math.max(0, due - Date.now())))
  }
  await session.close()

  const rows = finals.map(final => ({
    lang: final.lang,
    startMs: final.startMs,
    endMs: final.endMs,
    lagMs: final.endMs === undefined ? null : final.wallMs - final.endMs,
    /** 発話の開始から、その行が最初に見えるまで(速報を含む) */
    visibleAfterStartMs: (firstSeenWall.get(final.utteranceId) ?? final.wallMs) - final.startMs,
    /** 同じ言語で時間の重なる表示(別の行の速報を含む)が最初に出た時刻 − 発話の終端 */
    firstShownAfterEndMs: Math.min(...shown.filter(item => item.lang === final.lang &&
      item.startMs < (final.endMs ?? final.startMs) && (item.endMs ?? item.startMs) > final.startMs)
      .map(item => item.wallMs), final.wallMs) - (final.endMs ?? final.startMs),
    ...(redact ? { chars: final.text.length, script: scriptClass(final.text) } : { text: final.text })
  }))
  const summary = {
    input: redact ? '(redacted)' : input,
    primary,
    secondary: secondary ?? null,
    audioMs: Math.round(pcm.length / 32),
    finals: rows.length,
    retractedDrafts: retracted,
    byLang: rows.reduce<Record<string, number>>((acc, row) => ({ ...acc, [row.lang ?? '?']: (acc[row.lang ?? '?'] ?? 0) + 1 }), {}),
    contentFieldsEmitted: redact ? 0 : undefined,
    rows
  }
  const out = value('--out')
  if (out) {
    mkdirSync(dirname(resolve(out)), { recursive: true })
    writeFileSync(resolve(out), JSON.stringify(summary, null, 2) + '\n')
  }
  console.log(JSON.stringify(summary, null, 1))
}

void main().catch(error => { console.error(error); process.exitCode = 1 })
