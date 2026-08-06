/**
 * ローカルLLM(Ollama)翻訳のスモークテスト(S2-3)。実行: npx tsx scripts/test-translate-local.ts
 */
import { getLlm } from '../src/main/pipeline/llm'
import { LlmTranslator } from '../src/main/pipeline/translate/openai'

async function main(): Promise<void> {
  const llm = await getLlm()
  if (!llm) {
    console.log('LLM: none detected')
    process.exit(1)
  }
  console.log('LLM:', llm.label)
  const tr = new LlmTranslator(llm)

  const t0 = Date.now()
  let enJa = ''
  for await (const d of tr.translateStream({
    text: "Let's move on to the deployment timeline. Can your team hit the September date?",
    targetLang: 'ja',
    mode: 'subtitle',
    context: ''
  })) {
    enJa += d
  }
  console.log(`EN→JA (${Date.now() - t0}ms):`, enJa.trim())

  const t1 = Date.now()
  let jaEn = ''
  for await (const d of tr.translateStream({
    text: '来週の金曜までにデプロイを完了する予定です。',
    targetLang: 'en',
    mode: 'subtitle',
    context: ''
  })) {
    jaEn += d
  }
  console.log(`JA→EN (${Date.now() - t1}ms):`, jaEn.trim())
  process.exit(0)
}

void main()
