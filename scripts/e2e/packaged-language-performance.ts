/** Public synthetic playback through the packaged app's real tap/mic/AEC. */
import { _electron as electron } from '@playwright/test'
import { execFile, execFileSync, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdirSync, mkdtempSync, writeFileSync, symlinkSync, readFileSync, rmSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { createHash } from 'node:crypto'
import { IPC } from '../../src/shared/ipc'
import { RuntimePerformanceObserver, assertDebugPortOwner, contentFreeCaptureState } from './runtime-performance-observer'
const run=promisify(execFile), pause=(ms:number)=>new Promise(r=>setTimeout(r,ms))
const root=process.cwd(), binary=process.argv[2], language=process.argv[3] ?? 'vi'
const durationMs=Number(process.env.JIDO_PERF_SECONDS??60)*1000
const output=resolve(process.argv[4] ?? 'test-results/cpu-language/packaged.json')
const voices:Record<string,[string,string]>={
  en:['Samantha','The quarterly budget review starts next Friday. Please share the agenda tomorrow.'],
  vi:['Linh','Cuộc họp tiếp theo diễn ra vào thứ hai. Có ba người tham gia. Vui lòng chia sẻ tài liệu trước cuộc họp.'],
  id:['Damayanti','Rapat berikutnya diadakan pada hari Senin. Ada tiga peserta. Silakan bagikan dokumen sebelum rapat.']}
if(!binary || !voices[language])throw new Error('binary/language required')
const privateRoot=resolve(root,'../../../.local-diagnostics')
mkdirSync(privateRoot,{recursive:true,mode:0o700})
const scratch=mkdtempSync(join(privateRoot,'cpu-packaged-'))
const observer=new RuntimePerformanceObserver(root,scratch)
const report:any={startedAt:new Date().toISOString(),language,myLang:'ja',artifactPurpose:'diagnostic-only',releaseGate:'RED',
  binary,asarSha256:createHash('sha256').update(readFileSync(resolve(binary,'../../Resources/app.asar'))).digest('hex'),
  scope:`${durationMs/1000}s public synthetic remote playback through real system tap, physical mic and AEC; no independent near-end speaker; local captions/translation, not Boost speech output.`,
  retention:'delete_after_diagnosis',contentFieldsEmitted:0,calibration:observer.calibration}
async function main(){
 let app:Awaited<ReturnType<typeof electron.launch>>|undefined
 try{
  assertDebugPortOwner()
  mkdirSync(join(scratch,'models'))
  symlinkSync(join(root,'data/models/ggml-large-v3-turbo.bin'),join(scratch,'models/ggml-large-v3-turbo.bin'))
  writeFileSync(join(scratch,'language-preferences-v2.json'),JSON.stringify({schemaVersion:2,revision:1,selfLanguage:'ja',otherLanguage:language,selfLanguageSource:'user',v1MtimeAtMigration:null}),{mode:0o600})
  const audio=join(scratch,'public.wav'),[voice,text]=voices[language]
  execFileSync('/usr/bin/say',['-v',voice,'-o',audio,'--data-format=LEI16@16000',text])
  const env=Object.fromEntries(Object.entries(process.env).filter(([key,value])=>value!==undefined&&!/(?:API[_-]?KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)|^JIDO_/iu.test(key)))
  app=await electron.launch({executablePath:binary,args:[`--user-data-dir=${scratch}`,'--lang=ja-JP'],env:{...env,JIDO_DEBUG:'1',JIDO_EDITION:'personal',JIDO_PROCESSING_MODE:'local',JIDO_STT_ENGINE:'auto'}})
  app.process().stdout?.on('data',()=>{});app.process().stderr?.on('data',()=>{})
  observer.start(app.process().pid!)
  const page=await app.firstWindow();await page.locator('.cockpit').waitFor()
  assertDebugPortOwner(app.process().pid!)
  await page.evaluate(channels=>{
   const stats={remotePartial:0,remoteFinal:0,myFinal:0,translationDone:0}
   ;(window as any).__cpuStats=stats
   ;(window as any).cockpit.on(channels.transcript,(s:any)=>{if(s.speaker==='me'){if(s.isFinal)stats.myFinal++}else if(s.isFinal)stats.remoteFinal++;else stats.remotePartial++})
   ;(window as any).cockpit.on(channels.translation,(e:any)=>{if(e.done)stats.translationDone++})
  },{transcript:IPC.M2R.TRANSCRIPT,translation:IPC.M2R.TRANSLATION})
  const state=async()=>fetch('http://127.0.0.1:8299/state').then(r=>r.json())
  observer.stage='stopped-idle';await pause(5000)
  observer.stage='start';
  if(process.env.JIDO_PERF_PROFILE)await app.evaluate(async()=>{
   const {Session}=process.getBuiltinModule('inspector');const session=new Session();session.connect()
   ;(globalThis as any).__cpuProfile=session
   await new Promise<void>((resolve,reject)=>session.post('Profiler.enable',(e:Error)=>e?reject(e):resolve()))
   await new Promise<void>((resolve,reject)=>session.post('Profiler.start',(e:Error)=>e?reject(e):resolve()))
  })
  if(process.env.JIDO_PERF_SAMPLE)spawn('/usr/bin/sample',[String(app.process().pid!), '4', '1', '-file',process.env.JIDO_PERF_SAMPLE],{stdio:'ignore'})
  await page.getByRole('button',{name:/^● (?:開始|Start)$/u}).click()
  let ready=await state();const deadline=Date.now()+40000
  while(!ready.status.sttReady&&Date.now()<deadline){await pause(250);ready=await state()}
  report.ready=contentFreeCaptureState(ready)
  if(process.env.JIDO_PERF_PROFILE){
   const profile=await app.evaluate(()=>new Promise((resolve,reject)=>{
    const session=(globalThis as any).__cpuProfile
    session.post('Profiler.stop',(error:Error,result:unknown)=>{session.disconnect();error?reject(error):resolve(result)})
   }))
   writeFileSync(process.env.JIDO_PERF_PROFILE,JSON.stringify(profile))
  }
  if(!ready.status.sttReady||ready.status.recordingEnabled)throw new Error('meeting-not-ready')
  observer.stage='meeting-silence';await pause(5000)
  observer.stage='playback';const start=Date.now()
  while(Date.now()-start<durationMs)await run('/usr/bin/afplay',['-t',String(Math.min(15,(durationMs-(Date.now()-start))/1000)),audio],{timeout:20000})
  report.playbackMs=Date.now()-start
  observer.stage='speech-tail';await pause(5000)
  report.beforeStop=contentFreeCaptureState(await state())
  report.events=await page.evaluate(()=>(window as any).__cpuStats)
  observer.stage='stop';await page.getByRole('button',{name:/停止|Stop/u}).first().click()
  await pause(5000);report.afterStop=contentFreeCaptureState(await state())
  if(!report.events.remoteFinal || !report.events.translationDone)throw new Error('recognition-or-translation-not-complete')
  report.outcome='measured'
 }catch(error){report.outcome='failed';report.error=String(error)}
 finally{
  observer.stage='quit-drain';if(app)await app.close();observer.stop();
  report.samples=observer.samples;report.usageByStage=observer.summary();report.observerError=observer.failure?.message??null
  await pause(1000)
  report.survivors=observer.survivors();rmSync(scratch,{recursive:true,force:true});report.deletedAt=new Date().toISOString()
  mkdirSync(resolve(output,'..'),{recursive:true});writeFileSync(output,JSON.stringify(report,null,2)+'\n')
  console.log(JSON.stringify({output,outcome:report.outcome,error:report.error,events:report.events,usage:report.usageByStage}))
  if(report.outcome!=='measured'||report.observerError||report.survivors.length)process.exitCode=1
 }
}
void main()
