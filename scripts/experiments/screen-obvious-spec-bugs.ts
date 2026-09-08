/** Content-free reproductions for PRODUCT-SPEC-SCREENING-2026-09-08.
 * This is a screening report, not a passing release gate. No providers or user files are touched.
 */
import { DetailedMinutesGenerator } from '../../src/main/pipeline/minutes/DetailedMinutesGenerator'
import { LiveMinutesGenerator } from '../../src/main/pipeline/minutes/LiveMinutesGenerator'
import { ContextStore } from '../../src/main/pipeline/context/ContextStore'
import { minutesTextsEquivalent } from '../../src/shared/liveMinutes'
import { verifiedMinutesFactKind } from '../../src/main/pipeline/minutes/MinutesFactLedger'
import { shouldGenerateLiveMinutes } from '../../src/shared/liveMinutesSchedule'
import { config } from '../../src/main/config'
import type { TranscriptSegment } from '../../src/shared/types'
const brief={agenda:'',participants:'',myRole:'',glossary:[]}
const seg=(id:string,text:string,speaker='S1'):TranscriptSegment=>({id,text,speaker,startMs:Number(id)*1000,isFinal:true,lang:'en'})
function fake(local:boolean, response?:(req:any)=>any) {
 const calls:any[]=[]
 const create=async(req:any)=> {
  calls.push(req)
  const evidence=JSON.parse(req.messages.at(-1).content).evidence
  const result=response?response(req):{sections:[{title:'計画の確認',summary:'計画の条件を確認した。',evidenceIds:evidence.map((e:any)=>e.evidenceId),details:[]}]}
  return {choices:[{message:{content:JSON.stringify(result)}}]}
 }
 return {calls,llm:{local,fastModel:'fake',qualityModel:'fake',client:{chat:{completions:{create}}}}}
}
async function main(){
 const results:any[]=[]
 const affirmative='この長期的な開発プロジェクトについて当初の条件のまま正式に採用する'
 const negative=affirmative+'わけではない'
 const a=fake(true);const dedup=await new DetailedMinutesGenerator(a.llm as never).generateDocument([seg('1',affirmative),seg('2',negative)],brief,'ja')
 results.push({id:'S03',claim:'negation-survives-deduplication',expected:2,actual:dedup.document.evidenceCount,violation:dedup.document.evidenceCount!==2,equivalent:minutesTextsEquivalent(affirmative,negative)})
 const b=fake(true,()=>({sections:[{title:'作業の担当',summary:'二名の担当を確認した。',evidenceIds:['E1','E2'],details:[]}],actions:[
  {text:'報告書を作成する。',speaker:'Alice',owner:'Alice',deadline:'Friday',evidenceIds:['E1']},
  {text:'報告書を作成する。',speaker:'Bob',owner:'Bob',deadline:'Monday',evidenceIds:['E2']}
 ]}))
 const tasks=await new DetailedMinutesGenerator(b.llm as never).generateDocument([seg('1','Alice will write the report by Friday.','Alice'),seg('2','Bob will write the report by Monday.','Bob')],brief,'ja')
 results.push({id:'S04',claim:'distinct-task-owners-survive',expected:2,actual:tasks.document.actions.length,violation:tasks.document.actions.length!==2})
 const decisions={en:'We agreed to proceed.',ja:'この方針で合意した。',zh:'我们决定采用这个方案。',ko:'이 계획을 승인했습니다.',de:'Wir haben den Vorschlag beschlossen.',fr:'Nous avons décidé de poursuivre.',es:'Hemos aprobado el plan.'}
 const classified=Object.fromEntries(Object.entries(decisions).map(([lang,text])=>[lang,verifiedMinutesFactKind('decision',text)]))
 results.push({id:'S05',claim:'decisions-work-across-languages',actual:classified,violation:Object.values(classified).some(kind=>kind!=='decision')})
 const before=fake(true),after=fake(false),store=new ContextStore()
 for(let i=1;i<=3;i++)store.addSegment(seg(String(i),`以前の議題${i}。${'検証手順と設計条件について確認した。'.repeat(8)}`))
 const live=new LiveMinutesGenerator(before.llm as never,store)
 await live.update('ja');live.replaceLlm(after.llm as never)
 store.addSegment(seg('4','新しく発生した議題を確認した。'))
 await live.update('ja')
 const resent=new Set(after.calls.flatMap(req=>JSON.parse(req.messages.at(-1).content).evidence.map((e:any)=>e.segmentId)).filter(id=>id!=='4'))
 results.push({id:'S06',claim:'provider-recovery-does-not-backfill-local-history',expected:0,actual:resent.size,violation:resent.size>0})
 const g=fake(true)
 await new DetailedMinutesGenerator(g.llm as never).generateDocument([seg('1','Acme requires review.')],{...brief,glossary:[{term:'Acme',translation:'指定の正式表記'}]},'ja')
 const received=g.calls.some(call=>call.messages.some((m:any)=>m.content.includes('指定の正式表記')))
 results.push({id:'S07',claim:'minutes-receive-configured-glossary',expected:true,actual:received,violation:!received})
 const automatic=shouldGenerateLiveMinutes({sinceStartMs:4*60000,sinceLastMs:Number.MAX_SAFE_INTEGER,force:false},config.liveMinutes)
 results.push({id:'S08',claim:'short-meeting-has-automatic-live-minutes',minutes:4,actual:automatic,violation:!automatic,classification:'design-review'})
 console.log(JSON.stringify({screening:true,releaseVerdict:null,externalCalls:0,results},null,2))
}
void main()
