/** Read-only sample benchmark. Explicit session path required; only metrics are printed.
 * node --import tsx scripts/benchmark-local-minutes-finalization.ts <session directory>
 * Uses six representative source chunks, then one synthesis of their valid summaries.
 * Neither step is a full-meeting quality/latency benchmark. No network or meeting writes.
 */
import { readFileSync, realpathSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { parseEventLines, foldSegments } from '../src/shared/meetingLog'
import { DetailedMinutesGenerator } from '../src/main/pipeline/minutes/DetailedMinutesGenerator'
import { AppleFmClient } from '../src/main/pipeline/appleFm'
import { config } from '../src/main/config'
import { parseJsonLoose, type Llm } from '../src/main/pipeline/llm'
import { minutesProseLanguageMismatch } from '../src/shared/minutesLanguage'
import { estimateTokens } from '../src/main/pipeline/profile/tokens'

type Request = { model: string; messages: Array<{ role: string; content: string }>; max_completion_tokens: number; structuredOutput?: 'minutes-v1' }
async function main() {
  const directory = process.argv[2]
  if (!directory) throw new Error('Provide a session directory explicitly')
  const source = readFileSync(join(directory, 'segments.jsonl'), 'utf8')
  const segments = foldSegments(parseEventLines(source).events).segments.filter(s => s.isFinal)
  const requests: Request[] = []
  const llm = { local: true, qualityModel: 'apple-fm', client: { chat: { completions: { create: async (r: Request) => {
    requests.push(r)
    const evidence = JSON.parse(r.messages.at(-1)!.content).evidence
    return { choices: [{ message: { content: JSON.stringify({ sections: [{ title: '負荷計測用', summary: '仮の内容を整理した。', evidenceIds: evidence.map((e: { evidenceId: string }) => e.evidenceId), details: [] }] }) } }] }
  } } } } } as unknown as Llm
  await new DetailedMinutesGenerator(llm).generateDocument(segments, { agenda: '', participants: '', myRole: '', glossary: [] }, 'ja')
  const helperSrc = resolve(dirname(realpathSync(config.appleFm.helperBin)), '../../scripts/llm-apple.swift')
  const client = new AppleFmClient({ ...config.appleFm, helperSrc, lane: 'minutes-final-timing' })
  const actual = client.asOpenAi()
  let expired = false
  const deadline = setTimeout(() => { expired = true; client.dispose() }, 180_000)
  const samples: Array<Record<string, unknown>> = []
  const summaries: string[] = []
  try {
    const count = Math.min(6, requests.length)
    for (const index of Array.from({ length: count }, (_, i) => count === 1 ? 0 : Math.round(i * (requests.length - 1) / (count - 1)))) {
      if (expired) break
      const request = requests[index], started = Date.now()
      try {
        const result = await actual.chat.completions.create(request as never)
        const parsed = parseJsonLoose(result.choices[0]?.message?.content ?? '')
        const sections = Array.isArray(parsed.sections) ? parsed.sections as Array<{ title?: string; summary?: string; evidenceIds?: string[] }> : []
        const input = JSON.parse(request.messages.at(-1)!.content).evidence as Array<{ evidenceId: string; text: string }>
        const available = new Set(input.map(e => e.evidenceId)), covered = new Set<string>()
        const valid = sections.length > 0 && sections.every(section => {
          for (const id of section.evidenceIds ?? []) if (available.has(id)) covered.add(id)
          return !!section.summary && !minutesProseLanguageMismatch(`${section.title ?? ''} ${section.summary}`, 'ja', input.map(e => e.text).join('\n'))
        })
        if (valid) for (const section of sections) summaries.push(`${section.title}: ${section.summary}`)
        samples.push({ chunkIndex: index, elapsedMs: Date.now()-started, inputChars: request.messages.at(-1)!.content.length, summaryChars: sections.reduce((n,s) => n+(s.summary?.length ?? 0),0), inputEvidence: available.size, summaryReferencedEvidence: covered.size, languageAndShapePassed: valid, summaryReferencesComplete: covered.size === available.size })
      } catch (error) { samples.push({ chunkIndex: index, elapsedMs: Date.now()-started, failed: true, reason: error instanceof Error ? error.message.slice(0,180) : 'unknown' }) }
      console.log(JSON.stringify({ phase: 'source-sample', ...samples.at(-1) }))
    }
    let synthesis: Record<string,unknown> = { skipped: true }
    if (!expired && summaries.length > 0) {
      // Fixed bounded sample; do not silently claim all meeting topics are represented.
      const prompt = summaries.join('\n').slice(0, 1800)
      const started = Date.now()
      try {
        const result = await actual.chat.completions.create({ model: 'apple-fm', max_completion_tokens: 450, messages: [
          { role: 'system', content: '以下は会議の一部の話題メモです。日本語で、関連する論点をまとめ、議論の流れと対立点を説明してください。決定・担当・期限が書かれていなければ作らないでください。原文にない結論は断定しないでください。300字以内。' },
          { role: 'user', content: prompt }
        ] })
        const text = result.choices[0]?.message?.content ?? ''
        synthesis = { elapsedMs: Date.now()-started, inputChars: prompt.length, outputChars: text.length, nonemptyAndLanguagePassed: !!text.trim() && !minutesProseLanguageMismatch(text,'ja',prompt), sampleOnly: true, requestedCharLimit: 300, charLimitPassed: text.length <= 300 }
      } catch (error) { synthesis = { elapsedMs: Date.now()-started, failed: true, reason: error instanceof Error ? error.message.slice(0,180) : 'unknown' } }
    }
    console.log(JSON.stringify({ phase: 'result', sourceSha256: createHash('sha256').update(source).digest('hex'), sourceChars: segments.reduce((n,s)=>n+s.text.length,0), estimatedSourceTokens: estimateTokens(segments.map(s=>s.text).join('\n')), totalChunks: requests.length, sampled: samples.length, expired, samples, synthesis, caveat: 'sample timing only; semantic accuracy and whole-meeting finalization unverified' }))
  } finally { clearTimeout(deadline); client.dispose() }
}
void main().catch(error => { console.error(error); process.exitCode = 1 })
