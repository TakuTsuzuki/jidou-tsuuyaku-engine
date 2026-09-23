/** Diagnostic experiment only: inference on/off with unchanged model/native options. */
import {spawn,execFileSync} from 'node:child_process'
import {mkdtempSync,readFileSync,writeFileSync,rmSync,mkdirSync,createWriteStream} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {RuntimePerformanceObserver} from './runtime-performance-observer'
const root=process.cwd(),scratch=mkdtempSync(join(tmpdir(),'jido-whisper-isolation-'))
const pause=(ms:number)=>new Promise(r=>setTimeout(r,ms))
const ports=[18178,18179],languages=['vi','id']
const speech=[['Linh','Cuộc họp tiếp theo diễn ra vào thứ hai. Có ba người tham gia. Vui lòng chia sẻ tài liệu trước cuộc họp.'],['Damayanti','Rapat berikutnya diadakan pada hari Senin. Ada tiga peserta. Silakan bagikan dokumen sebelum rapat.']]
const observer=new RuntimePerformanceObserver(root,scratch),children:ReturnType<typeof spawn>[]=[],logs:ReturnType<typeof createWriteStream>[]=[]
const report:any={scope:'causal diagnostic: same native large-v3-turbo, 8 threads per lane; public synthetic vi/id, inference on/off; excludes app capture, translation and UI',startedAt:new Date().toISOString(),stages:[],calibration:observer.calibration}
async function main(){try{
 for(const port of ports){try{execFileSync('/usr/sbin/lsof',['-nP',`-iTCP:${port}`,'-sTCP:LISTEN','-t']);throw Error('diagnostic-port-occupied')}catch(e){if((e as any).status!==1)throw e}}
 const waves=speech.map(([voice,text],i)=>{const p=join(scratch,i+'.wav');execFileSync('/usr/bin/say',['-v',voice,'-o',p,'--data-format=LEI16@16000',text]);return readFileSync(p)})
 observer.start(process.pid)
 for(const port of ports){const c=spawn(join(root,'vendor/whisper.cpp/build/bin/whisper-server'),['-m',join(root,'data/models/ggml-large-v3-turbo.bin'),'--port',String(port),'-t','8','-bs','1'],{stdio:['ignore','ignore','pipe']});children.push(c);const log=createWriteStream(join(scratch,port+'.log'));logs.push(log);c.stderr!.pipe(log)}
 const deadline=Date.now()+90000
 for(const port of ports){while(true){if(children.some(c=>c.exitCode!==null))throw Error('server-exited');try{if((await fetch(`http://127.0.0.1:${port}/health`)).ok)break}catch{}if(Date.now()>deadline)throw Error('server-ready-timeout');await pause(250)}}
 report.pids=children.map(c=>c.pid)
 for(const [stage,active,seconds] of [['idle-1',0,10],['single-1',1,18],['idle-2',0,10],['dual',2,18],['idle-3',0,10],['single-2',1,18],['idle-4',0,10]] as const){
  observer.stage=stage;const until=Date.now()+seconds*1000,counts=[0,0],elapsed:number[][]=[[],[]]
  await Promise.all(Array.from({length:active},(_,lane)=>(async()=>{while(Date.now()<until){const t=Date.now(),form=new FormData();form.append('file',new Blob([waves[lane]]),'audio.wav');form.append('response_format','verbose_json');form.append('no_language_probabilities','true');form.append('temperature','0');form.append('temperature_inc','0.2');form.append('language',languages[lane]);const r=await fetch(`http://127.0.0.1:${ports[lane]}/inference`,{method:'POST',body:form,signal:AbortSignal.timeout(30000)});if(!r.ok)throw Error('inference-http-'+r.status);const data=await r.json() as any;if(!data.text?.trim())throw Error('empty-transcription');counts[lane]++;elapsed[lane].push(Date.now()-t);await pause(Math.max(0,800-(Date.now()-t)))}})()))
  if(!active)await pause(seconds*1000)
  report.stages.push({stage,counts,latenciesMs:elapsed});console.log(JSON.stringify(report.stages.at(-1)))
 }
 report.outcome='measured'
}catch(e){report.outcome='failed';report.error=String(e)}finally{
 observer.stop();for(const c of children)if(c.exitCode===null)c.kill();await pause(1000)
 report.samples=observer.samples;report.observerError=observer.failure?.message??null;report.serverExitCodes=children.map(c=>({code:c.exitCode,signal:c.signalCode}));report.serverLogTails=report.outcome==='failed'?ports.map(p=>{try{return readFileSync(join(scratch,p+'.log'),'utf8').split('\n').slice(-20)}catch{return[]}}):undefined
 const output=resolve('test-results/cpu-language/whisper-load-isolation.json');mkdirSync(resolve(output,'..'),{recursive:true});writeFileSync(output,JSON.stringify(report,null,2)+'\n');for(const l of logs)l.end();rmSync(scratch,{recursive:true,force:true});console.log(JSON.stringify({output,outcome:report.outcome,error:report.error}));if(report.outcome!=='measured')process.exitCode=1
}}
void main()
