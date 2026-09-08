/** Read-only workload probe: synthetic model replies, no AI/network calls or transcript output. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { strict as assert } from 'node:assert'
import { parseEventLines, foldSegments } from '../src/shared/meetingLog'
import { DetailedMinutesGenerator, MinutesGenerationCache } from '../src/main/pipeline/minutes/DetailedMinutesGenerator'
import { MinutesGenerator } from '../src/main/pipeline/minutes/MinutesGenerator'
import type { Llm } from '../src/main/pipeline/llm'

async function main() {
  const directory = process.argv[2]
  if (!directory) throw new Error('Usage: node --import tsx scripts/diagnose-minutes-workload.ts <session directory>')
  const source = readFileSync(join(directory, 'segments.jsonl'), 'utf8')
  const parsed = parseEventLines(source)
  const segments = foldSegments(parsed.events).segments.filter(s => s.isFinal)
  const brief = { agenda: '', participants: '', myRole: '', glossary: [] }
  let calls = 0
  const prompts: number[] = []
  const mock: Llm = {
    local: true, fastModel: 'diagnostic', qualityModel: 'diagnostic', label: 'no model',
    client: { chat: { completions: { create: async (request: { messages: Array<{ content: string }> }) => {
      calls++
      const prompt = request.messages.at(-1)!.content
      prompts.push(prompt.length)
      const evidence = JSON.parse(prompt).evidence as Array<{ evidenceId: string }>
      return { choices: [{ message: { content: JSON.stringify({ sections: [{
        title: '診断用の仮要約', synopsis: '会議で論点を検討した。', summary: '会議で取り上げた論点と説明を整理した。',
        evidenceIds: evidence.map(e => e.evidenceId), details: []
      }] }) } }] }
    } } } } as unknown as Llm['client']
  }
  const samples: Array<{ step: string; calls: number; cpuWallMs: number }> = []
  async function measure(step: string, run: () => Promise<unknown>) {
    const before = calls, start = performance.now()
    await run()
    samples.push({ step, calls: calls - before, cpuWallMs: Math.round(performance.now() - start) })
  }
  const cache = new MinutesGenerationCache()
  const live = new DetailedMinutesGenerator(mock, { cache })
  await measure('first-generation', () => live.generate(segments, brief, 'ja'))
  await measure('same-generator-repeat', () => live.generate(segments, brief, 'ja'))
  const saved = new MinutesGenerator(mock, { cache })
  await measure('save-after-live', () => saved.generate(segments, brief, 'ja'))
  await measure('same-save-generator-repeat', () => saved.generate(segments, brief, 'ja'))
  assert(samples[0].calls > 0)
  assert.equal(samples[1].calls, 0, 'successful live cache must be reused')
  assert.equal(samples[2].calls, 0, 'saving must reuse the meeting cache')
  assert.equal(samples[3].calls, 0, 're-export must not regenerate unchanged content')
  console.log(JSON.stringify({ sourceSha256: createHash('sha256').update(source).digest('hex'),
    finalizedSegments: segments.length, sourceChars: segments.reduce((n,s) => n+s.text.length,0),
    droppedLogLines: parsed.dropped, simulatedModel: true, emptyBrief: true,
    maxPromptChars: Math.max(...prompts), samples,
    note: 'Call counts for current source with successful synthetic replies; not model timing or semantic quality.'
  }, null, 2))
}
void main().catch(error => { console.error(error); process.exitCode = 1 })
