/** Real packaged app: legacy migration, eight visible choices, Apple-only capture and translation. */
import { _electron as electron } from '@playwright/test'
import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { IPC } from '../../src/shared/ipc'
import { RuntimePerformanceObserver, assertDebugPortOwner, contentFreeCaptureState, assertCaptureFlow } from './runtime-performance-observer'
const run=promisify(execFile), pause=(ms:number)=>new Promise(r=>setTimeout(r,ms))
const binary=process.argv[2], output=resolve('test-results/apple-eight/packaged.json')
const expected=['en','ja','zh-Hans','ko','es','fr','de','pt-BR']
if(!binary)throw Error('packaged executable required')
const scratch=mkdtempSync(join(tmpdir(),'jido-apple-eight-ui-'))
const observer=new RuntimePerformanceObserver(process.cwd(),scratch)
const report:any={scope:'public synthetic remote audio through real capture/AEC; not long-meeting or semantic qualification',releaseGate:'RED',contentFieldsEmitted:0,
  asarSha256:createHash('sha256').update(readFileSync(resolve(binary,'../../Resources/app.asar'))).digest('hex')}
async function main(){
 let app:Awaited<ReturnType<typeof electron.launch>>|undefined
 try{
  assertDebugPortOwner()
  writeFileSync(join(scratch,'language-preferences-v2.json'),JSON.stringify({schemaVersion:2,revision:1,selfLanguage:'ja',otherLanguage:'vi',selfLanguageSource:'user',v1MtimeAtMigration:null}),{mode:0o600})
  const wav=join(scratch,'public.wav')
  execFileSync('/usr/bin/say',['-v','Samantha','-o',wav,'--data-format=LEI16@16000','The quarterly budget review starts next Friday. Please share the agenda tomorrow.'])
  const env=Object.fromEntries(Object.entries(process.env).filter(([key,value])=>value!==undefined&&!/(?:API[_-]?KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)|^JIDO_/iu.test(key)))
  app=await electron.launch({executablePath:binary,args:[`--user-data-dir=${scratch}`,'--lang=ja-JP'],env:{...env,JIDO_DEBUG:'1',JIDO_EDITION:'personal',JIDO_PROCESSING_MODE:'local',JIDO_STT_ENGINE:'localWhisper'}})
  app.process().stdout?.on('data',()=>{});app.process().stderr?.on('data',()=>{})
  observer.start(app.process().pid!)
  const page=await app.firstWindow();await page.locator('.cockpit').waitFor();assertDebugPortOwner(app.process().pid!)
  const self=page.getByRole('combobox',{name:/^(自分の言語|My language)$/}), other=page.getByRole('combobox',{name:/^(相手の言語|Other language)$/})
  await self.waitFor();await page.waitForFunction(()=>!document.querySelector<HTMLSelectElement>('.language-header-field select')?.disabled)
  const choices=await self.locator('option').evaluateAll(options=>options.map(o=>(o as HTMLOptionElement).value))
  if(JSON.stringify(choices)!==JSON.stringify(expected))throw Error('visible-language-set-mismatch')
  report.visibleLanguages=choices
  report.migratedPreferences=JSON.parse(readFileSync(join(scratch,'language-preferences-v2.json'),'utf8'))
  if(report.migratedPreferences.otherLanguage!==null||report.migratedPreferences.selfLanguage!=='ja')throw Error('legacy-pair-not-migrated')
  if(await other.inputValue()!=='')throw Error('legacy-language-still-visible')
  await other.selectOption('en')
  await page.waitForFunction(()=>!document.querySelector<HTMLSelectElement>('.language-header-field select')?.disabled)
  await page.evaluate(channels=>{
   const stats={remoteFinal:0,translationDone:0};(window as any).__appleStats=stats
   ;(window as any).cockpit.on(channels.transcript,(s:any)=>{if(s.speaker!=='me'&&s.isFinal)stats.remoteFinal++})
   ;(window as any).cockpit.on(channels.translation,(e:any)=>{if(e.done)stats.translationDone++})
  },{transcript:IPC.M2R.TRANSCRIPT,translation:IPC.M2R.TRANSLATION})
  const state=async()=>fetch('http://127.0.0.1:8299/state').then(r=>r.json())
  observer.stage='startup';await pause(2000)
  await page.getByRole('button',{name:/^● (?:開始|Start)$/u}).click()
  let ready=await state();const deadline=Date.now()+45000
  while(!ready.status.sttReady&&Date.now()<deadline){await pause(250);ready=await state()}
  if(!ready.status.sttReady||ready.status.recordingEnabled)throw Error('meeting-not-ready')
  const processes=execFileSync('/bin/ps',['-axo','ppid=,comm='],{encoding:'utf8'}).split('\n').filter(line=>Number(line.trim().split(/\s+/)[0])===app!.process().pid).map(line=>line.trim().replace(/^\d+\s+/,''))
  report.appleChildren=processes.filter(p=>p.endsWith('/stt-apple')).length
  report.whisperChildren=processes.filter(p=>/whisper/i.test(p)).length
  if(report.appleChildren!==2||report.whisperChildren!==0)throw Error('recognizer-process-set-mismatch')
  observer.stage='playback';await run('/usr/bin/afplay',[wav],{timeout:20000});await run('/usr/bin/afplay',[wav],{timeout:20000});await pause(6000)
  report.capture=contentFreeCaptureState(await state());assertCaptureFlow(report.capture)
  report.events=await page.evaluate(()=>(window as any).__appleStats)
  if(!report.events.remoteFinal||!report.events.translationDone)throw Error('recognition-or-translation-not-complete')
  if(/Whisper|文字起こしモデル.*(?:準備|ダウンロード)/i.test(await page.locator('body').innerText()))throw Error('retired-model-ui-visible')
  mkdirSync(resolve(output,'..'),{recursive:true});await page.screenshot({path:resolve(output,'../packaged.png')})
  await page.getByRole('button',{name:/停止|Stop/u}).first().click();await pause(2000)
  report.modelDirectoryCreated=existsSync(join(scratch,'models'))
  if(report.modelDirectoryCreated)throw Error('retired-model-directory-created')
  report.outcome='passed'
 }catch(error){report.outcome='failed';report.error=String(error)}
 finally{
  observer.stage='quit';if(app)await app.close();observer.stop()
  report.usageByStage=observer.summary();report.observerError=observer.failure?.message??null
  mkdirSync(resolve(output,'..'),{recursive:true});writeFileSync(output,JSON.stringify(report,null,2)+'\n')
  rmSync(scratch,{recursive:true,force:true});console.log(JSON.stringify(report))
 }
 if(report.outcome!=='passed')process.exitCode=1
}
void main().catch(error=>{console.error(String(error));process.exitCode=1})
