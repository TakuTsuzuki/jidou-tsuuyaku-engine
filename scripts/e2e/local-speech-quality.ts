import { whisperConfig } from '../../experimental/whisper/config'
/** Known public speech, live-paced through the actual production STT adapters. */
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:net'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { createHash } from 'node:crypto'
import { parseWavPcm16 } from '../../src/shared/wav'
import { config } from '../../src/main/config'
import { AppleSpeechStt } from '../../src/main/pipeline/stt/appleSpeech'
import { LocalWhisperStt } from '../../experimental/whisper/localWhisper'
import { stopAllServers } from '../../experimental/whisper/serverPool'
import type { SttProvider } from '../../src/main/pipeline/stt/SttProvider'

import { cases, gradeSpeech } from './local-speech-quality-cases'

const delay=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms))
async function freePort():Promise<number> {
  const server=createServer()
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
  const port=(server.address() as {port:number}).port
  await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()))
  return port
}
async function main():Promise<void> {
  const scratch=mkdtempSync(join(tmpdir(),'jido-speech-quality-'))
  const ports={remote:await freePort(),my:await freePort()}
  const providers:SttProvider[]=[new AppleSpeechStt({...config.appleStt,isPackaged:true}),
    new LocalWhisperStt({...whisperConfig,ports,allowPortTakeover:false})]
    .filter(provider=>!process.env.JIDO_QUALITY_PROVIDER||provider.name===process.env.JIDO_QUALITY_PROVIDER)
  if(!providers.length)throw new Error('unknown qualification provider')
  const sha=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex')
  const artifacts={appleHelperSha256:sha(readFileSync(config.appleStt.helperBin)),
    whisperModelSha256:sha(readFileSync(whisperConfig.modelPath)),
    whisperBinarySha256:sha(readFileSync(whisperConfig.serverBin)),threads:whisperConfig.threads}
  const results:unknown[]=[]
  let failed=false
  try {
    for(const fixture of cases){
      const file=join(scratch,`${fixture.id}.wav`)
      execFileSync('/usr/bin/say',['-v',fixture.language==='ja'?'Kyoko':'Samantha','-o',file,
        '--data-format=LEI16@16000',fixture.text])
      const parsed=parseWavPcm16(readFileSync(file))
      if(!parsed||parsed.sampleRate!==16000||parsed.channels!==1||parsed.data.length===0)throw new Error('invalid PCM')
      const pcm=parsed.data
      for(const provider of providers){
        const finals:string[]=[],errors:string[]=[]
        let started=0,firstPartialMs:number|null=null,lastFinalMs:number|null=null
        const session=await provider.start({language:fixture.language,sampleRate:16000,channel:'remote',
          onEvent:event=>{
            if(!event.isFinal && firstPartialMs===null)firstPartialMs=performance.now()-started
            if(event.isFinal){finals.push(event.text);lastFinalMs=performance.now()-started}
          },onError:error=>errors.push(error.name)})
        try {
          started=performance.now()
          for(let at=0;at<pcm.length;at+=1600){
            session.sendAudio(pcm.subarray(at,Math.min(pcm.length,at+1600)))
            await delay(Math.max(0,started+(at+1600)/32-performance.now()))
          }
          for(let i=0;i<30;i++){session.sendAudio(Buffer.alloc(1600));await delay(50)}
          await session.flush?.()
        } finally {await session.close()}
        const text=finals.join(' '),grade=gradeSpeech(fixture,text)
        const pass=errors.length===0&&finals.length>0&&firstPartialMs!==null&&grade.pass
        failed ||= !pass
        results.push({id:fixture.id,provider:provider.name,pass,reference:fixture.text,actual:text,pcmSha256:sha(pcm),
          criticalPass:grade.criticalPass,characterErrorRate:grade.characterErrorRate,firstPartialMs,lastFinalMs,audioDurationMs:pcm.length/32,errors})
      }
    }
  } finally {stopAllServers()}
  const output=process.argv[2]??join(scratch,'quality.json')
  writeFileSync(output,JSON.stringify({status:failed?'FAIL':'PASS',artifacts,
    scope:'8 known synthetic phrases; Japanese/English, negation, dates, amounts and owners. Not a general accuracy claim.',results},null,2)+'\n')
  console.log(JSON.stringify({output,status:failed?'FAIL':'PASS',cases:results.length}))
  if(failed)process.exitCode=1
}
void main().catch(error=>{console.error(error);process.exitCode=1})
