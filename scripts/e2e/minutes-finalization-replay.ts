/**
 * S49-6 / AP-105: 保管録音を実STT→実議事録パイプラインへ流し、停止後の議事録が
 * `minutes-incomplete` になるかだけを見るreplay(Electron窓・実マイクを使わない)。
 *
 * 実アプリ全体のreplay(`recorded-meeting-performance.ts`)は packaged app・RAM volume・
 * 実system tap/物理マイクを要求するため、議事録段の前後比較には重すぎる。ここは
 * **同じ製品コード**(Apple SpeechAnalyzer → DetailedMinutesGenerator → LocalMinutesFinalizer
 * → 実Apple MT修復lane)を使い、判定だけを `assessRecordedMinutes` と共有する。
 * 字幕・CPU・UIは対象外で、性能・意味品質のqualificationではない。
 *
 * usage: tsx scripts/e2e/minutes-finalization-replay.ts <before|after> [output.json]
 *   before = 原文言語を`auto`として渡す(修正前と同じ「全対応言語でのauto判定」)
 *   after  = STTが確定した原文言語をそのまま渡す(S49-6の候補限定)
 */
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { join, resolve } from 'node:path'
import { config } from '../../src/main/config'
import { AppleTranslator } from '../../src/main/pipeline/translate/appleMt'
import { getAppleFmClient, disposeAppleFmClients } from '../../src/main/pipeline/appleFm'
import { MinutesGenerator } from '../../src/main/pipeline/minutes/MinutesGenerator'
import { DetailedMinutesGenerator, MinutesGenerationCache } from '../../src/main/pipeline/minutes/DetailedMinutesGenerator'
import { assessRecordedMinutes } from './recorded-meeting-performance'
import type { Llm } from '../../src/main/pipeline/llm'
import type { MeetingBrief, TranscriptSegment } from '../../src/shared/types'

const hash = (value: Buffer | string): string => createHash('sha256').update(value).digest('hex')

/** 保管wav(PCM16LE/16kHz/mono)をstt-appleへ実時間より速く流し、確定発言だけを取る。 */
export async function transcribe(wav: string, locale: string): Promise<TranscriptSegment[]> {
  const file = readFileSync(wav)
  if (file.subarray(0, 4).toString() !== 'RIFF') throw new Error('corpus-not-wav')
  let offset = 12
  let pcm: Buffer | null = null
  while (offset + 8 <= file.length) {
    const id = file.subarray(offset, offset + 4).toString()
    const size = file.readUInt32LE(offset + 4)
    if (id === 'data') { pcm = file.subarray(offset + 8, offset + 8 + size); break }
    offset += 8 + size + (size % 2)
  }
  if (!pcm) throw new Error('corpus-no-pcm')
  const child = spawn(join(config.appleFm.helperBin, '../stt-apple'), ['run', '--locale', locale],
    { stdio: ['pipe', 'pipe', 'inherit'] })
  const segments: TranscriptSegment[] = []
  let rest = ''
  child.stdout.on('data', (bytes: Buffer) => {
    rest += bytes.toString('utf8')
    let index: number
    while ((index = rest.indexOf('\n')) >= 0) {
      const line = rest.slice(0, index); rest = rest.slice(index + 1)
      if (!line.trim()) continue
      let event: Record<string, unknown>
      try { event = JSON.parse(line) } catch { continue }
      if (event.type !== 'final' || event.stream !== 'accurate') continue
      const text = String(event.text ?? '').trim()
      if (!text) continue
      segments.push({ id: `remote:g1:u${segments.length}`, speaker: 'S1', lang: locale.slice(0, 2) as 'en',
        text, isFinal: true, startMs: Number(event.startMs ?? 0) })
    }
  })
  const done = new Promise<void>((done) => child.on('close', () => done()))
  // 16kHz mono PCM16 = 32,000 bytes/s. Feed in 100 ms frames without real-time pacing.
  for (let at = 0; at < pcm.length; at += 3_200) {
    if (!child.stdin.write(pcm.subarray(at, at + 3_200))) {
      await new Promise((drained) => child.stdin.once('drain', drained))
    }
  }
  child.stdin.end()
  await done
  return segments
}

async function main(): Promise<void> {
  const variant = process.argv[2] === 'before' ? 'before' : 'after'
  const root = resolve(__dirname, '../..')
  const corpusRoot = process.env.JIDO_LOCAL_CORPUS_ROOT
  if (!corpusRoot) throw new Error('corpus-env-missing')
  const wav = join(corpusRoot, 'silent-near-end.remote.wav')
  const brief: MeetingBrief = { agenda: '', participants: '', myRole: '', glossary: [] }
  const started = Date.now()
  const transcribed = await transcribe(wav, 'en-US')
  const segments = variant === 'before'
    ? transcribed.map((segment) => ({ ...segment, lang: 'auto' as const }))
    : transcribed
  const sttMs = Date.now() - started

  const minutesTranslator = new AppleTranslator({ ...config.appleMt, lane: 'minutes' })
  const llm: Llm = { client: getAppleFmClient('minutes', config.appleFm).asOpenAi(), fastModel: 'apple-fm',
    qualityModel: 'apple-fm', label: config.appleFm.label, local: true, provider: 'apple' }
  const cache = new MinutesGenerationCache()
  const minutesStarted = Date.now()
  const body = await new MinutesGenerator(llm, { cache, minutesTranslator }).generate(segments, brief, 'ja', 'standard')
  const minutesMs = Date.now() - minutesStarted
  // 被覆の内訳は同じ入力の文書段から読む(cache共有のため追加のFM要求は出ない)。
  const { document } = await new DetailedMinutesGenerator(llm, { cache, minutesTranslator })
    .generateDocument(segments, brief, 'ja')

  const report = {
    scope: 'Recorded remote corpus through real Apple STT and the real minutes pipeline. No Electron window, no live microphone, no captions, no CPU or semantic-quality qualification.',
    variant, sourceLanguageBinding: variant === 'before' ? 'auto (all supported languages)' : 'STT-confirmed evidence languages (S49-6)',
    recording: { file: 'silent-near-end.remote.wav', sha256: hash(readFileSync(wav)) },
    runnerSha256: hash(readFileSync(__filename)),
    sttMs, minutesMs,
    finalSegmentCount: segments.length,
    unavailableSourceCount: new Set([...document.sections.filter((section) => section.unavailable)
      .flatMap((section) => section.evidenceIds), ...(document.incompleteEvidenceIds ?? [])]).size,
    incompleteEvidenceCount: document.incompleteEvidenceIds?.length ?? 0,
    sections: document.sections.length,
    // 末尾の発言が議事録から参照されているか(停止直前の区間が落ちていないことの機械的証拠)。
    citedTrailingFinalCount: [...new Set([...body.matchAll(/<!-- sources: ([^<>]+) -->/gu)]
      .flatMap((match) => match[1].split(', ').map((id) => id.trim())))]
      .filter((id) => segments.slice(-5).some((segment) => segment.id === id)).length,
    trailingWindow: 5,
    minutes: assessRecordedMinutes(body, segments.map((segment) => segment.id))
  }
  const output = process.argv[3] ?? join(root, `test-results/runtime-audio/minutes-finalization-${variant}.json`)
  mkdirSync(resolve(output, '..'), { recursive: true })
  writeFileSync(output, JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify(report, null, 2))
  minutesTranslator.dispose()
  disposeAppleFmClients()
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(__filename)) {
  void main().catch((error) => { console.error(String(error)); process.exitCode = 1 })
}
