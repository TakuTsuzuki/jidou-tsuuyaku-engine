/** Local-only final-edit benchmark from accumulated Markdown. No meeting files are written.
 * node --import tsx scripts/benchmark-local-minutes-edit.ts <minutes.md> <segments.jsonl> <output.json>
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { AppleFmClient } from '../src/main/pipeline/appleFm'
import { config } from '../src/main/config'
import { LocalMinutesFinalizer } from '../src/main/pipeline/minutes/LocalMinutesFinalizer'
import { MinutesGenerationCache } from '../src/main/pipeline/minutes/DetailedMinutesGenerator'
import { parseEventLines, foldSegments } from '../src/shared/meetingLog'
import type { Llm } from '../src/main/pipeline/llm'
async function main() {
  const [minutesPath, sourcePath, outputPath] = process.argv.slice(2)
  if (!outputPath) throw new Error('Provide minutes, source, and local output paths')
  const markdown = readFileSync(minutesPath,'utf8'), raw = readFileSync(sourcePath,'utf8')
  const evidence = foldSegments(parseEventLines(raw).events).segments.filter(s => s.isFinal).map(s => ({ evidenceId:s.id, segmentId:s.id, text:s.text, speaker:s.speaker, startMs:s.startMs }))
  const known = new Set(evidence.map(e => e.evidenceId))
  const sections = [...markdown.matchAll(/^#### (.+)\n([\s\S]*?)(?=^#{1,4} |$(?![\s\S]))/gm)].map(m => {
    const evidenceIds = [...m[2].matchAll(/<!-- sources: (.*?) -->/g)].flatMap(x => x[1].split(/,\s*/)).filter(id => known.has(id))
    const text = m[2].replace(/<!--[\s\S]*?-->/g,'').trim()
    return {title:m[1], synopses:[text.split('\n').filter(Boolean)[0] ?? ''], summaries:[text], evidenceIds, details:[]}
  })
  const client = new AppleFmClient({...config.appleFm, helperSrc:resolve('scripts/llm-apple.swift'),lane:'minutes-final-edit-benchmark'})
  const actual = client.asOpenAi(), calls: Array<Record<string,unknown>> = []
  const llm = {local:true,provider:'apple',qualityModel:'apple-fm',client:{chat:{completions:{create:async (r:any,o:any) => {
    const started = Date.now()
    try { const reply = await actual.chat.completions.create(r,o); calls.push({schema:r.structuredOutput,inputChars:r.messages.at(-1).content.length,elapsedMs:Date.now()-started,reply:reply.choices[0]?.message?.content}); return reply }
    catch(e) {calls.push({schema:r.structuredOutput,elapsedMs:Date.now()-started,failed:true,reason:String(e)});throw e}
  }}}}} as unknown as Llm
  const started=Date.now()
  try {
    const edit=await new LocalMinutesFinalizer(llm,new MinutesGenerationCache()).edit({sections,decisions:[],actions:[],questions:[],participants:[],evidenceCount:evidence.length},evidence,{agenda:'',participants:'',myRole:'',glossary:[]},'ja',{deadlineMs:started+config.liveMinutes.finalTotalBudgetMs})
    const metrics={elapsedMs:Date.now()-started,topics:sections.length,sourceSha256:createHash('sha256').update(raw).digest('hex'),calls,complete:edit.complete,overviewChars:edit.overview.length,verifiedChecks:edit.checks.length,caveat:'Reconstructed notes from saved Markdown, not a full live meeting replay; semantic quality not scored.'}
    writeFileSync(outputPath,JSON.stringify({metrics,edit},null,2));console.log(JSON.stringify({...metrics,calls:calls.map(({reply,...call})=>call)}))
  } finally {client.dispose()}
}
void main().catch(e=>{console.error(e);process.exitCode=1})
