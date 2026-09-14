import { parseWavPcm16 } from '../../src/shared/wav'
/** Current eight-language Apple-only native smoke. Public synthetic speech, no retained content. */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtempSync, readFileSync, writeFileSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
const run=promisify(execFile)
const fixtures=[
 ['ja','ja-JP','Kyoko','次回の会議は月曜日です。資料を先に共有してください。'],
 ['en','en-US','Samantha','The next meeting is on Monday. Please share the documents before the meeting.'],
 ['zh','zh-CN','Tingting','下次会议在星期一举行。请提前分享会议资料。'],
 ['ko','ko-KR','Yuna','다음 회의는 월요일입니다. 회의 전에 자료를 공유해 주세요.'],
 ['es','es-ES','Mónica','La próxima reunión es el lunes. Por favor, comparte los documentos antes de la reunión.'],
 ['fr','fr-FR','Thomas','La prochaine réunion aura lieu lundi. Merci de partager les documents avant la réunion.'],
 ['de','de-DE','Anna','Das nächste Treffen findet am Montag statt. Bitte teilen Sie die Unterlagen vor dem Treffen.'],
 ['pt','pt-BR','Luciana','A próxima reunião será na segunda-feira. Por favor, compartilhe os documentos antes da reunião.']
]
async function main(){
 const scratch=mkdtempSync(join(tmpdir(),'jido-apple-eight-')),helper=resolve('vendor/bin/stt-apple')
 const results:unknown[]=[]
 try{
  for(const [language,locale,voice,text] of fixtures){
   const {stdout:setup}=await run(helper,['prepare','--locale',locale,'--keep-locales',`ja-JP,en-US,${locale}`],{timeout:180000})
   const inventory=JSON.parse(setup.trim());if(inventory.installed?.[locale]!==true)throw Error(`asset-not-ready:${locale}`)
   const wav=join(scratch,language+'.wav');await run('/usr/bin/say',['-v',voice,'-o',wav,'--data-format=LEI16@16000',text])
   const parsed=parseWavPcm16(readFileSync(wav));if(!parsed||parsed.sampleRate!==16000||parsed.channels!==1)throw Error('invalid-fixture')
   const pcm=join(scratch,language+'.pcm');writeFileSync(pcm,parsed.data)
   const started=Date.now()
   const {stdout}=await run(helper,['run','--locale',locale,'--input-file',pcm,'--realtime'],{timeout:90000,maxBuffer:4000000})
   const events=stdout.trim().split('\n').map(line=>JSON.parse(line))
   const finals=events.filter(e=>e.type==='final'&&e.stream==='accurate')
   const complete=events.some(e=>e.type==='complete')
   const result={language,locale,elapsedMs:Date.now()-started,eventCount:events.length,finalCount:finals.length,complete,keys:events[0]?Object.keys(events[0]):[]}
   results.push(result);console.log(JSON.stringify(result))
   if(!finals.length||!complete)throw Error(`recognition-incomplete:${locale}`)
  }
 }finally{
  rmSync(scratch,{recursive:true,force:true})
  const output=resolve(process.argv[2]??'test-results/apple-eight/native-smoke.json');mkdirSync(resolve(output,'..'),{recursive:true})
  writeFileSync(output,JSON.stringify({scope:'public synthetic Apple recognition; not a semantic quality qualification',helper,results,contentFieldsEmitted:0},null,2)+'\n')
 }
}
void main().catch(e=>{console.error(String(e));process.exitCode=1})
