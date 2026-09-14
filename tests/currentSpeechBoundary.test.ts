import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { rollup } from 'rollup'
import { currentSpeechBoundary, assertCurrentSpeechResources } from '../scripts/current-speech-boundary.mjs'
import { classifyPersonalSourcePath } from '../scripts/personal-source/policy.mjs'
const roots: string[]=[]
function fixture(){const root=mkdtempSync(join(tmpdir(),'speech-boundary-'));roots.push(root);return root}
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true})})
it('actual bundling permits Apple but rejects even a transitive experimental import',async()=>{
 const root=fixture(),entry=join(root,'entry.js');writeFileSync(entry,'export const engine="Apple"')
 const good=await rollup({input:entry,plugins:[currentSpeechBoundary()]});await good.close()
 mkdirSync(join(root,'experimental'));writeFileSync(join(root,'experimental','whisper.js'),'console.log("future")')
 writeFileSync(join(root,'adapter.js'),'import "./experimental/whisper.js"')
 writeFileSync(entry,'import "./adapter.js"')
 await expect(rollup({input:entry,plugins:[currentSpeechBoundary()]})).rejects.toThrow('cannot import experimental')
})
it('assembled resources allow Apple/speaker assets but reject Whisper binaries and model bytes',async()=>{
 const root=fixture();writeFileSync(join(root,'stt-apple'),'fixture');writeFileSync(join(root,'eres2netv2.onnx'),'fixture')
 await expect(assertCurrentSpeechResources(root)).resolves.toBeUndefined()
 for(const name of ['whisper-server','ggml-large-v3-turbo.bin']){
  writeFileSync(join(root,name),'fixture');await expect(assertCurrentSpeechResources(root)).rejects.toThrow('forbidden');rmSync(join(root,name))
 }
})
it('source export and default setup exclude future engine and model acquisition',()=>{
 for(const path of ['experimental/whisper/localWhisper.ts','experimental/whisper/WhisperModelManager.ts',
  'scripts/materialize-whisper-release-assets.mjs','scripts/whisper-release-assets-lib.mjs','scripts/test-local-stack.ts'])
  expect(classifyPersonalSourcePath(path).export,path).toBe(false)
 expect(readFileSync('scripts/download-models.sh','utf8')).not.toMatch(/huggingface|ggml|WhisperModelManager/)
 for(const path of ['electron.vite.config.ts','scripts/personal-source/templates/electron.vite.config.ts'])
  expect(readFileSync(path,'utf8')).toContain('currentSpeechBoundary()')
 for(const path of ['electron-builder.config.cjs','scripts/personal-source/templates/electron-builder.config.cjs'])
  expect(readFileSync(path,'utf8')).toContain('assertCurrentSpeechResources')
})
