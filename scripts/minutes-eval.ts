// 詳細議事録の品質評価(MINUTES-REBUILD §4)。標準出力へは数値と ID だけを出し、本文は --out にだけ書く。
//
//   採点だけ:   npx tsx scripts/minutes-eval.ts score <minutes.md> --session <sessions/<stamp>> --gold <gold.json> [--backend cloud|local]
//   生成+採点: npx tsx scripts/minutes-eval.ts run --backend local|cloud --session <dir> --gold <gold.json> --out <dir> [--calendar <event.json>]
//
// 正解議事録・保存会議・出力は root の /.local-diagnostics/ か /.local-audio-corpus/ に置く(SECURITY-PRIVACY §4.3/§4.4)。
// cloud は会議本文を OpenAI へ送る。会議ごとに owner の同意を得てから使う(MINUTES-REBUILD §4.4)。
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import OpenAI from 'openai'
import { passes, scoreMinutes, type EvalSegment, type GoldMinutes } from '../src/shared/minutesV2/evaluate'
import { parseEventLines, foldSegments } from '../src/shared/meetingLog'
import type { TranscriptSegment } from '../src/shared/types'
import type { CalendarCandidateEvent } from '../src/shared/history'
import { renderComposedMinutes, renderMinutesFile } from '../src/shared/minutesV2/render'
import type { Llm } from '../src/main/pipeline/llm'

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 ? process.argv[index + 1] : undefined
}

function sessionSegments(sessionDir: string): TranscriptSegment[] {
  return foldSegments(parseEventLines(readFileSync(join(sessionDir, 'segments.jsonl'), 'utf8')).events).segments.filter((segment) => segment.isFinal)
}

function evalSegments(segments: readonly TranscriptSegment[]): EvalSegment[] {
  return segments.map(({ id, speaker, startMs, text }) => ({ id, speaker, startMs, text }))
}

function report(markdown: string, segments: readonly TranscriptSegment[], goldPath: string, backend: 'cloud' | 'local', extra: Record<string, unknown> = {}): void {
  const score = scoreMinutes(markdown, evalSegments(segments), JSON.parse(readFileSync(goldPath, 'utf8')) as GoldMinutes)
  console.log(JSON.stringify({ backend, ...passes(score, backend), ...extra, score }, null, 2))
}

async function localLlm(): Promise<{ llm: Llm; dispose(): void }> {
  const { AppleFmClient } = await import('../src/main/pipeline/appleFm')
  const { config } = await import('../src/main/config')
  const client = new AppleFmClient({ ...config.appleFm, helperSrc: resolve('scripts/llm-apple.swift'), lane: 'minutes-eval' })
  return { llm: { client: client.asOpenAi(), fastModel: 'apple-fm', qualityModel: 'apple-fm', label: 'Apple FM', local: true, provider: 'apple' }, dispose: () => client.dispose() }
}

async function cloudLlm(): Promise<{ llm: Llm; dispose(): void }> {
  const { config } = await import('../src/main/config')
  const keyPath = arg('key-file')
  const apiKey = process.env.OPENAI_API_KEY ?? (keyPath ? readFileSync(keyPath, 'utf8').trim() : '')
  if (!apiKey) throw new Error('cloud eval needs OPENAI_API_KEY or --key-file')
  return { llm: { client: new OpenAI({ apiKey }), fastModel: config.listen.translator.model, qualityModel: arg('model') ?? config.llm.qualityModel, label: 'OpenAI', local: false, provider: 'openai' }, dispose: () => {} }
}

async function run(): Promise<void> {
  const session = arg('session')
  const goldPath = arg('gold')
  const out = arg('out')
  const backend = arg('backend') === 'cloud' ? 'cloud' : 'local'
  if (!session || !goldPath || !out) throw new Error('--session, --gold and --out are required')
  const { composeDraft } = await import('../src/main/minutesV2/compose')
  const segments = sessionSegments(session)
  const calendar = arg('calendar') ? JSON.parse(readFileSync(arg('calendar')!, 'utf8')) as CalendarCandidateEvent : null
  const workPath = join(out, `work-${backend}.json`)
  const work = existsSync(workPath) ? JSON.parse(readFileSync(workPath, 'utf8')) as Record<string, unknown> : {}
  const meeting = JSON.parse(readFileSync(join(session, 'meeting.json'), 'utf8')) as { t0WallMs: number; myLang: 'ja'; meetingLang: 'ja' }
  const { llm, dispose } = backend === 'cloud' ? await cloudLlm() : await localLlm()
  const started = Date.now()
  let lastProgress = ''
  try {
    const result = await composeDraft({
      segments, backend, llm, lang: meeting.myLang, calendar, glossary: [],
      work,
      onWork: (next) => { writeFileSync(workPath, JSON.stringify(next)); chmodSync(workPath, 0o600) },
      onProgress: (done, total) => {
        const line = `${done}/${total}`
        if (line !== lastProgress) { lastProgress = line; process.stderr.write(`\r${line}`) }
      }
    })
    process.stderr.write('\n')
    const body = renderComposedMinutes(result.composed, result.roster, result.turns)
    const lastEnd = Math.max(...segments.map((segment) => segment.endMs ?? segment.startMs))
    const file = renderMinutesFile({
      stamp: 'eval', title: `eval ${backend}`, startedAtMs: meeting.t0WallMs, durationMin: Math.max(1, Math.round(lastEnd / 60_000)),
      myLang: meeting.myLang, meetingLang: meeting.meetingLang, calendarTitle: calendar?.title
    }, body, segments, result.roster)
    const outFile = join(out, `minutes-${backend}.md`)
    writeFileSync(outFile, file)
    chmodSync(outFile, 0o600)
    report(file, segments, goldPath, backend, { elapsedMs: Date.now() - started, invariantRepairs: result.report, pendingTurns: result.composed.pendingTurnIds.length, turns: result.turns.length })
  } finally { dispose() }
}

const [command, file] = process.argv.slice(2)
if (command === 'score' && file) {
  const session = arg('session')
  const goldPath = arg('gold')
  if (!session || !goldPath) { console.error('--session and --gold are required'); process.exit(2) }
  report(readFileSync(file, 'utf8'), sessionSegments(session), goldPath, arg('backend') === 'cloud' ? 'cloud' : 'local')
} else if (command === 'run') {
  void run().catch((error) => { console.error(error); process.exitCode = 1 })
} else {
  console.error('usage: tsx scripts/minutes-eval.ts score <minutes.md> | run --backend local|cloud ... (see header)')
  process.exit(2)
}
