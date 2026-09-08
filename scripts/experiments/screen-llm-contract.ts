/** In-process engine/server contract probe; mocked authority, money and provider only. */
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
async function main(){
 const serverRoot=process.argv[2]
 if(!serverRoot)throw new Error('pass the kakigori-server checkout path')
 const {registerLlmRoute}=await import(pathToFileURL(resolve(serverRoot,'packages/core/src/llm/route.ts')).href)
 const authority={credentialRef:'synthetic-provider',mode:'test',authorityDigest:'a'.repeat(64),expiresAt:'2099-12-31T23:59:59.999Z'}
 let handle:any,requestedBudget:unknown,providerBudget:unknown,providerCalls=0,reservations=0
 registerLlmRoute({post:(_path:string,handler:any)=>{handle=handler}},{
  rateLimiter:{consume:()=>({allowed:true})},
  providers:{select:()=>({authority,complete:async(req:any)=>{providerCalls++;providerBudget=req.max_tokens;return {id:'test',object:'chat.completion',created:1,model:'demo',choices:[{index:0,message:{role:'assistant',content:'ok'},finish_reason:'stop'}],usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}}}})},
  evidenceSpool:{persist:async()=> 'synthetic',acknowledge:async()=>undefined},
  calls:{
   verifyCredential:async()=>({account_id:'test-account',organization_id:'test-org',project_environment_id:'test-env',environment_mode:'test'}),
   getModelPolicy:async()=>({input_estimate_chars_per_token:4,max_output_tokens_cap:100}),
   reserveResponse:async(req:any)=>{requestedBudget=req.maxOutputTokens;return {hold_id:1,max_output_tokens:req.maxOutputTokens??100,deduplicated:reservations++>0,provider_credential_ref:authority.credentialRef,provider_environment_mode:'test',provider_authority_digest:authority.authorityDigest,provider_authority_expires_at:authority.expiresAt,reservation_generation:1,terminal_evidence_capability:'tec_'+'b'.repeat(64)}},
   enqueueProviderTerminalEvidence:async()=>({}),releaseResponse:async()=>undefined
  }
 })
 const invoke=async()=>{
  let status=200,body:any
  const reply={status:(code:number)=>{status=code;return reply},header:()=>reply,send:(value:any)=>{body=value;return reply}}
  await handle({headers:{authorization:'Bearer kk_test_'+'A'.repeat(43),'idempotency-key':'synthetic-contract-request-001'},ip:'127.0.0.1',body:{model:'demo',messages:[{role:'user',content:'synthetic text'}],max_completion_tokens:32}},reply)
  return {status,code:body?.error?.code??null}
 }
 const first=await invoke(),retry=await invoke()
 console.log(JSON.stringify({screening:true,externalCalls:0,moneyEffects:0,results:[
  {id:'S10',claim:'engine-output-budget-reaches-server',clientBudget:32,reservationBudget:requestedBudget??null,providerBudget,first,violation:requestedBudget!==32},
  {id:'S11',claim:'same-prompt-explicit-regeneration-can-complete',retry,providerCalls,violation:retry.status===409}
 ]},null,2))
}
void main()
