/** Synthetic-only live benchmark. Never point this JIDO_E2E runner at OWNER recordings. */
import { _electron as electron } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { createHash } from 'node:crypto'
import { IPC } from '../../src/shared/ipc'
import { summarizeUsage, unfinishedTranslations, unrenderedUpdates } from './meeting-performance-metrics'
import { parseWavPcm16 } from '../../src/shared/wav'
import { minutesUnavailableText } from '../../src/shared/minutesLanguage'

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const root = process.cwd()
const output = resolve(process.argv[2] ?? 'test-results/meeting-performance.json')
const durationMs = Number(process.env.JIDO_PERF_SECONDS ?? 60) * 1000
const engine = process.env.JIDO_STT_ENGINE ?? 'appleSpeech'
const translate = process.env.JIDO_PERF_TRANSLATE === '1'
const myLang = process.env.JIDO_PERF_MY_LANG ?? 'ja'
const meetingLang = process.env.JIDO_PERF_MEETING_LANG ?? (translate ? 'en' : 'ja')
const runtimeRoot = resolve(process.env.JIDO_PERF_RUNTIME_ROOT ?? root)
const syntheticSpeech: Record<string, [string, string]> = {
  ja: ['Kyoko', '次回の確認は月曜日です。参加者は三人で、資料を先に共有します。'],
  en: ['Samantha', 'The quarterly budget review starts next Friday. Please share the agenda tomorrow.'],
  vi: ['Linh', 'Cuộc họp tiếp theo diễn ra vào thứ hai. Có ba người tham gia. Vui lòng chia sẻ tài liệu trước cuộc họp.'],
  id: ['Damayanti', 'Rapat berikutnya diadakan pada hari Senin. Ada tiga peserta. Silakan bagikan dokumen sebelum rapat.']
}
if (!syntheticSpeech[myLang] || !syntheticSpeech[meetingLang]) throw new Error('No public synthetic fixture for selected language')
const scratch = mkdtempSync(join(tmpdir(), 'jido-performance-'))
const usageBin = join(scratch, 'process-usage')
execFileSync('xcrun', ['clang', '-O2', join(root, 'scripts/e2e/process-usage.c'), '-o', usageBin])
const usage = (pids: number[]) => execFileSync(usageBin, pids.map(String), {encoding:'utf8'})
  .trim().split('\n').filter(Boolean).map(line => {
    const [pid, ownSeconds, exitedChildSeconds, rssBytes, born] = line.split(' ').map(Number)
    return {pid, ownSeconds, exitedChildSeconds, rssBytes, born}
  })
// A short-lived worker must be included even when it finishes between samples.
const before = usage([process.pid])[0]
execFileSync('/usr/bin/python3', ['-c', 'import time\nstart=time.process_time()\nwhile time.process_time()-start < 0.35: pass'])
const after = usage([process.pid])[0]
const calibration = {ownDelta:after.ownSeconds-before.ownSeconds,
  exitedChildDelta:after.exitedChildSeconds-before.exitedChildSeconds}
if(calibration.exitedChildDelta<0.30 || calibration.exitedChildDelta>0.80 || calibration.ownDelta>0.1)
  throw new Error('CPU calibration failed')

function listenerPids(): number[] {
  try { return execFileSync('/usr/sbin/lsof',['-nP','-iTCP:8299','-sTCP:LISTEN','-t'],
    {encoding:'utf8'}).trim().split(/\s+/).map(Number) }
  catch(error) { if((error as {status?:number}).status===1)return [];throw error }
}

function fixture(path: string): Buffer {
  const wav = parseWavPcm16(readFileSync(path))
  if(!wav || wav.sampleRate!==16000 || wav.channels!==1 || !wav.data.length)
    throw new Error(`invalid PCM fixture: ${path}`)
  return Buffer.concat([wav.data,Buffer.alloc(64000)])
}
const cycles=[meetingLang,myLang].map((language, lane) => {
  const wav = join(scratch, `lane-${lane}.wav`)
  const [voice, text] = syntheticSpeech[language]
  execFileSync('/usr/bin/say', ['-v',voice,'-o',wav,'--data-format=LEI16@16000',text])
  return fixture(wav)
})
mkdirSync(join(scratch,'models'))
symlinkSync(join(root,'data/models/ggml-large-v3-turbo.bin'),join(scratch,'models/ggml-large-v3-turbo.bin'))
writeFileSync(join(scratch,'language-preferences-v2.json'),JSON.stringify({schemaVersion:2,revision:1,
  selfLanguage:myLang,otherLanguage:meetingLang,selfLanguageSource:'user',v1MtimeAtMigration:null}))
const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>
  !/(?:API[_-]?KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/iu.test(key)))
const post=async(path:string,value?:unknown)=> {
  const response=await fetch(`http://127.0.0.1:8299${path}`,{method:'POST',
    headers:{'content-type':'application/json'},body:JSON.stringify(value??{})})
  if(!response.ok)throw new Error(`${path}: ${response.status}`)
  return response.json()
}
const state=async()=>fetch('http://127.0.0.1:8299/state').then(r=>r.json()) as Promise<any>

async function main():Promise<void> {
  if(listenerPids().length)throw new Error('another process owns the debug port')
  const sourceRevision=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim()
  const sourceDiffSha256=createHash('sha256').update(execFileSync('git',['diff','HEAD'])).digest('hex')
  const compiledFiles=Object.fromEntries(readdirSync(join(root,'out'),{recursive:true,encoding:'utf8'})
    .filter(path=>statSync(join(root,'out',path)).isFile()).sort().map(path=>[path,
      createHash('sha256').update(readFileSync(join(root,'out',path))).digest('hex')]))
  const nativeFiles=Object.fromEntries(readdirSync(join(root,'vendor/bin')).filter(name=>
    !name.startsWith('.') && statSync(join(root,'vendor/bin',name)).isFile()).sort().map(name=>[name,
    createHash('sha256').update(readFileSync(join(root,'vendor/bin',name))).digest('hex')]))
  const launchedAt=Date.now()
  const app=await electron.launch({args:[`--user-data-dir=${scratch}`,join(runtimeRoot,'out/main/index.js')],
    env:{...env,JIDO_EDITION:'personal',JIDO_E2E:'1',JIDO_E2E_MIC:'off',
      JIDO_E2E_UI_LANGUAGE:'ja',JIDO_PROCESSING_MODE:'local',JIDO_STT_ENGINE:engine}})
  const rootPid=app.process().pid!
  // Public synthetic fixtures only. Drain Electron pipes so diagnostics cannot stall the run.
  mkdirSync(resolve(output,'..'),{recursive:true})
  const appLog=createWriteStream(output.replace(/\.json$/u,'.app.log'))
  app.process().stdout?.pipe(appLog,{end:false})
  app.process().stderr?.pipe(appLog,{end:false})
  const known=new Set([rootPid])
  const samples:any[]=[]
  let stage='startup'
  let sampling=false
  const snapshot=()=> {
    if(sampling)return
    sampling=true
    try {
      const rows=execFileSync('/bin/ps',['-axo','pid=,ppid=,comm='],{encoding:'utf8'}).trim().split('\n').map(line=>{
        const [,pid,ppid,name]=line.match(/^\s*(\d+)\s+(\d+)\s+(.+)$/)??[]
        return {pid:Number(pid),ppid:Number(ppid),name}
      })
      let added=true
      while(added){added=false;for(const row of rows)if(known.has(row.ppid)&&!known.has(row.pid)){known.add(row.pid);added=true}}
      const family=rows.filter(row=>known.has(row.pid))
      const services=rows.filter(row=>/localspeechrecognition|corespeechd|modelmanagerd|ANECompilerService|\/aned$|aneuserd|intelligenced|intelligenceplatformd/iu.test(row.name)&&!known.has(row.pid))
      const readings=new Map(usage([...family,...services].map(row=>row.pid)).map(row=>[row.pid,row]))
      const measured=(rows:typeof family)=>rows.flatMap(row=>readings.has(row.pid)?[{...row,...readings.get(row.pid)!}]:[])
      const gpu=execFileSync('/usr/sbin/ioreg',['-r','-c','IOAccelerator','-l'],{encoding:'utf8'})
      samples.push({stage,wallMs:Date.now(),processes:measured(family),osServices:measured(services),
        osServicesDetected:services.length,osServicesUnreadable:services.filter(row=>!readings.has(row.pid)).length,
        gpuDevicePercent:Number(gpu.match(/"Device Utilization %"=(\d+)/)?.[1]??NaN)})
      if(samples.length%60===0)console.log(JSON.stringify({progress:true,stage,
        elapsedSeconds:Math.round((Date.now()-launchedAt)/1000),usage:summarizeUsage(samples.slice(-60))}))
    } finally {sampling=false}
  }
  const sampler=setInterval(snapshot,1000)
  try {
    snapshot()
    const page=await app.firstWindow()
    await page.locator('.cockpit').waitFor()
    if(listenerPids().join(',')!==String(rootPid))throw new Error('debug port is not owned by this app')
    const visibleAfterMs=Date.now()-launchedAt
    stage='stopped-idle';await delay(10000)
    // This observer records only synthetic IDs and lengths. rAF is a paint opportunity, not GPU presentation time.
    await page.evaluate((channels)=>{
      const metrics={events:[] as any[],removals:[] as any[],firstByLane:{} as Record<string,number>,minutes:[] as any[]}
      ;(window as any).__meetingPerf=metrics
      ;(window as any).cockpit.on(channels.remove,(event:any)=>{
        metrics.removals.push({id:event.id,receivedAt:Date.now()})
      })
      ;(window as any).cockpit.on(channels.minutes,(minutes:any)=>{
        if(!minutes.generatedAt)return
        metrics.minutes.push({receivedAt:Date.now(),generatedAt:minutes.generatedAt,
          unavailableSourceCount:minutes.unavailableSourceCount??0})
      })
      ;(window as any).cockpit.on(channels.transcript,(segment:any)=>{
        const receivedAt=Date.now()
        const lane=segment.speaker==='me'?'me':'remote'
        metrics.firstByLane[lane]??=receivedAt
        const entry={id:segment.id,lane,final:segment.isFinal,chars:segment.text.length,receivedAt,
          renderedAt:null as number|null,paintOpportunityAt:null as number|null}
        metrics.events.push(entry)
        requestAnimationFrame(()=>{
          const row=document.querySelector(`.segment[data-seg-id="${CSS.escape(segment.id)}"]`)
          if(!Array.from(row?.querySelectorAll('.seg-body > div')??[]).some(line=>line.textContent===segment.text))return
          entry.renderedAt=Date.now()
          requestAnimationFrame(()=>{entry.paintOpportunityAt=Date.now()})
        })
      })
    },{transcript:IPC.M2R.TRANSCRIPT,remove:IPC.M2R.TRANSCRIPT_REMOVE,minutes:IPC.M2R.LIVE_MINUTES})
    stage='listen-start'
    await post('/listen-start',{meetingLang,myLang})
    let readiness=await state()
    const readyDeadline=Date.now()+20000
    while(!readiness.status.sttReady && Date.now()<readyDeadline){await delay(100);readiness=await state()}
    if(!readiness.status.sttReady || (engine==='appleSpeech'&&!readiness.status.sttEngine.includes('Apple')))
      throw new Error(`required provider not ready: ${JSON.stringify(readiness.status)}`)
    // Negative control for the measurement gate, never part of the app.
    if(process.env.JIDO_PERF_TEST_UI_STALL==='1')await page.locator('.segments').evaluate(node=>node.remove())
    stage='meeting-silence';await delay(10000)
    stage='two-lane-speech'
    const started=performance.now(),inputStartedAt=Date.now()
    const pacing:number[]=[]
    let frame=0
    while(performance.now()-started<durationMs) {
      pacing.push(performance.now()-started-frame*50)
      await Promise.all(['/inject/meeting','/inject/mic'].map(async(path,lane)=>{
        const cycle=cycles[lane],offset=(frame*1600)%cycle.length,chunk=Buffer.alloc(1600)
        for(let i=0;i<chunk.length;i++)chunk[i]=cycle[(offset+i)%cycle.length]
        const response=await fetch(`http://127.0.0.1:8299${path}`,{method:'POST',body:chunk})
        if(!response.ok)throw new Error(`${path}: ${response.status}`)
      }))
      frame++
      await delay(Math.max(0,started+frame*50-performance.now()))
    }
    stage='speech-tail';await delay(3000)
    const beforeStop=await state()
    let ui=await page.evaluate(()=>(window as any).__meetingPerf)
    const naturalFinalsByLane=Object.fromEntries(['remote','me'].map(lane=>
      [lane,ui.events.filter((event:any)=>event.lane===lane&&event.final).length]))
    // These continuously repeated public fixtures must keep committing during the meeting.
    // An EOF burst cannot disguise a pipeline that stalled while captions stayed provisional.
    const stalledFinalLanes=durationMs<30000?[]:['remote','me'].filter(lane=>{
      const finals=ui.events.filter((event:any)=>event.lane===lane&&event.final)
      const times=[inputStartedAt,...finals.map((event:any)=>event.receivedAt),Date.now()]
      return times.some((time,index)=>index>0&&time-times[index-1]>30000)
    })
    for(const lane of ['remote','me']) {
      if(beforeStop.listenFlow[lane].sttConsumed===0||!ui.firstByLane[lane])throw new Error(`inactive lane: ${lane}`)
    }
    stage='stop-drain';const stoppingAt=Date.now();await post('/listen-stop')
    const stopMs=Date.now()-stoppingAt
    const stopped=await state()
    for(const lane of ['remote','me']) {
      const flow=stopped.listenFlow[lane]
      if(flow.ingestFrames!==frame || flow.sttConsumed!==frame || flow.journalDropped!==0)
        throw new Error(`audio frame mismatch: lane=${lane}, injected=${frame}, flow=${JSON.stringify(flow)}`)
    }
    const finalCountsByLane={me:stopped.segments.filter((s:any)=>s.isFinal&&s.speaker==='me').length,
      remote:stopped.segments.filter((s:any)=>s.isFinal&&s.speaker!=='me').length}
    if(!finalCountsByLane.me||!finalCountsByLane.remote)throw new Error('missing final lane')
    stage='after-stop';await delay(5000);snapshot()
    let savedMinutes:null|{bytes:number;sha256:string;incomplete:boolean;waitMs:number}=null
    if(process.env.JIDO_PERF_WAIT_MINUTES==='1') {
      stage='final-minutes'
      const minutesStarted=Date.now(),directory=join(scratch,'minutes')
      const deadline=minutesStarted+330000
      let path:string|undefined
      while(Date.now()<deadline) {
        const name=existsSync(directory)?readdirSync(directory).find(name=>name.endsWith('.md')):undefined
        if(name){path=join(directory,name);break}
        await delay(500)
      }
      if(path) {
        const body=readFileSync(path,'utf8')
        savedMinutes={bytes:Buffer.byteLength(body),sha256:createHash('sha256').update(body).digest('hex'),
          incomplete:!body.trim()||/生成失敗|最終整理は一部未完了|会議終了処理:/u.test(body)||
            minutesUnavailableText('ja').some(text=>body.includes(text)),waitMs:Date.now()-minutesStarted}
        writeFileSync(output.replace(/\.json$/u,'.minutes.md'),body)
      }
    }
    ui=await page.evaluate(()=>(window as any).__meetingPerf)
    const missingEvents=unrenderedUpdates(ui.events,ui.removals)
    const missingTranslations=translate?unfinishedTranslations(stopped.segments,myLang as any,meetingLang as any):[]
    const finalDisplay=await page.evaluate(({finals,translated,myLang,meetingLang}: {finals:any[],translated:boolean,myLang:string,meetingLang:string})=>{
      const rows=new Map(Array.from(document.querySelectorAll('.segment.final')).map(row=>
        [row.getAttribute('data-seg-id'),Array.from(row.querySelectorAll('.seg-body > div')).map(line=>line.textContent)]))
      return {
        missingFinals:finals.filter(segment=>!rows.get(segment.id)?.includes(segment.text)).map(segment=>segment.id),
        missingTranslationRows:!translated?[]:finals.filter(segment=>
          !rows.get(segment.id)?.includes(segment.translations?.[segment.speaker==='me'?meetingLang:myLang])).map(segment=>segment.id),
        remainingDrafts:document.querySelectorAll('.segment.partial').length
      }
    },{finals:stopped.segments.filter((segment:any)=>segment.isFinal),translated:translate,myLang,meetingLang})
    const {missingFinals,missingTranslationRows,remainingDrafts}=finalDisplay
    const metrics={schemaVersion:2,capturedAt:new Date().toISOString(),calibration,rootPid,visibleAfterMs,
      sourceRevision,sourceDiffSha256,compiledFiles,nativeFiles,
      myLang,meetingLang,artifact: {kind:'unpackaged-runtime',runtimeRoot,entrySha256:createHash('sha256').update(readFileSync(join(runtimeRoot,'out/main/index.js'))).digest('hex')},
      scope:'Synthetic PCM injected to real Electron + two STT lanes; excludes capture/gain/AEC audio path. OS services are shared, not uniquely attributable.',
      cpuConvention:'100% is one core. proc_pid_rusage uses calibrated mach clock conversion; cumulative family CPU includes exited children.',
      provider:beforeStop.status.sttEngine,durationMs,inputStartedAt,stopMs,finalCountsByLane,
      naturalFinalsByLane,stalledFinalLanes,translate,
      savedMinutes,
      translatedFinals:stopped.segments.filter((s:any)=>s.isFinal&&Object.keys(s.translations??{}).length>0).length,
      listenFlow:stopped.listenFlow,lastMeetingOutcome:stopped.status.lastMeetingOutcome,
      ui,missingFinals,missingTranslationRows,remainingDrafts,missingEvents,missingTranslations,pacing,samples,usageByStage:summarizeUsage(samples)}
    mkdirSync(resolve(output,'..'),{recursive:true});writeFileSync(output,JSON.stringify(metrics,null,2)+'\n')
    await page.screenshot({path:output.replace(/\.json$/u,'.png')})
    if(missingEvents.length||missingFinals.length||missingTranslationRows.length||remainingDrafts)
      throw new Error(`UI mismatch: events=${missingEvents.length}, finals=${missingFinals.length}, translations=${missingTranslationRows.length}, drafts=${remainingDrafts}`)
    if(missingTranslations.length||stalledFinalLanes.length||stopped.status.lastMeetingOutcome?.kind!=='complete')
      throw new Error(`meeting incomplete: translations=${missingTranslations.length}, stalledFinalLanes=${stalledFinalLanes.join(',')}, outcome=${stopped.status.lastMeetingOutcome?.kind}`)
    if(process.env.JIDO_PERF_WAIT_MINUTES==='1'&&(!savedMinutes||savedMinutes.incomplete))
      throw new Error('saved minutes did not complete')
    console.log(JSON.stringify({output,provider:metrics.provider,finalCountsByLane,stopMs}))
  } finally {
    clearInterval(sampler)
    await app.close()
    appLog.end()
    await delay(1000)
    const alive=execFileSync('/bin/ps',['-axo','pid=,ppid='],{encoding:'utf8'}).trim().split('\n').map(line=>line.trim().split(/\s+/).map(Number))
    const leaked=alive.filter(([pid])=>known.has(pid))
    if(leaked.length)throw new Error(`owned processes survived close: ${leaked.map(row=>row[0]).join(',')}`)
  }
}
void main().catch(error=>{console.error(error);process.exitCode=1})
