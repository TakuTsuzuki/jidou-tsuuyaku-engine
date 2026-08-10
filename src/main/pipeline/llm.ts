import OpenAI from 'openai'
import type { ProcessingMode } from '@shared/types'
import { config } from '../config'
import { ensureLlamaServer } from './llamaServer'

/**
 * LLMの自動選択(S2-3): OpenAIキー > ローカルOllama > 無効。
 * 全コンシューマ(翻訳/Rewriter/議事録/プロファイル蒸留)はこの1つのLlmを共有する。
 */
export interface Llm {
  client: OpenAI
  fastModel: string // 翻訳・LiveMinutes(速度優先)
  qualityModel: string // 議事録・プロファイル蒸留(品質優先)
  label: string // UI表示名
  local: boolean // ローカル(Ollama)か
  /** warmUp等がローカル実装を区別するための任意メタデータ。 */
  provider?: 'openai' | 'ollama' | 'llama'
}

let cached: Llm | null | undefined
let detectGeneration = 0
const warmedLlamaModels = new Set<string>()
let processingMode: ProcessingMode =
  process.env.JIDO_PROCESSING_MODE === 'local' ? 'local' : 'cloud'

export type LlmPlan = 'openai' | 'ollama-probe' | 'llama-local'

/** S20-2: ネットワークやSDKに依存しないプロバイダ選択の第一分岐。 */
export function selectLlmPlan(mode: ProcessingMode, hasOpenAiKey: boolean): LlmPlan {
  if (mode === 'local') return 'llama-local'
  return hasOpenAiKey ? 'openai' : 'ollama-probe'
}

/** S20-1: idle境界でmainから実効処理モードを切り替える。 */
export function setProcessingMode(mode: ProcessingMode): void {
  if (processingMode === mode) return
  processingMode = mode
  cached = undefined
  detectGeneration += 1
}

export function getProcessingMode(): ProcessingMode {
  return processingMode
}

export async function getLlm(force = false): Promise<Llm | null> {
  if (!force && cached !== undefined) return cached
  const generation = ++detectGeneration
  const detected = await detect()
  if (generation === detectGeneration) cached = detected
  return detected
}

/** OpenAIキーが使えなかった理由(refreshProvidersがUIメッセージに使う)。null=問題なし */
let openAiUnavailable: string | null = null
let localLlmUnavailable: string | null = null

export function openAiUnavailableReason(): string | null {
  return openAiUnavailable
}

export function localLlmUnavailableReason(): string | null {
  return localLlmUnavailable
}

async function detect(): Promise<Llm | null> {
  openAiUnavailable = null
  localLlmUnavailable = null
  const plan = selectLlmPlan(processingMode, !!process.env.OPENAI_API_KEY)
  if (plan === 'llama-local') {
    try {
      await ensureLlamaServer()
      return {
        client: new OpenAI({
          apiKey: 'llama-local',
          baseURL: `http://127.0.0.1:${config.localLlm.port}/v1`
        }),
        fastModel: config.localLlm.model,
        qualityModel: config.localLlm.model,
        label: config.localLlm.label,
        local: true,
        provider: 'llama'
      }
    } catch (err) {
      localLlmUnavailable = (err as Error).message.slice(0, 240)
      return null
    }
  }
  if (process.env.OPENAI_API_KEY) {
    const openai: Llm = {
      client: new OpenAI({ apiKey: process.env.OPENAI_API_KEY }),
      fastModel: config.listen.translator.model,
      qualityModel: config.llm.qualityModel,
      label: 'OpenAI',
      local: false,
      provider: 'openai'
    }
    // S2-6: キーの実効性を小さな実呼び出しで検証。無効キー・クレジット切れ等は
    // キーがあってもOllamaへフォールバックする(実地で翻訳全滅事故になったため)。
    // 注: max_completion_tokensが小さすぎると400になるモデルがあるため余裕を持たせる
    try {
      await openai.client.chat.completions.create(
        {
          model: openai.fastModel,
          messages: [{ role: 'user', content: 'ok' }],
          max_completion_tokens: 32
        },
        { timeout: 8000 }
      )
      return openai
    } catch (err) {
      const msg = (err as Error).message
      if (/credit|billing|quota|insufficient/i.test(msg)) {
        openAiUnavailable = 'クレジット不足(OpenAIの課金設定を確認)'
      } else if (/401|invalid api key|incorrect api key/i.test(msg)) {
        openAiUnavailable = 'キーが無効'
      } else if (/max_tokens|output limit|could not finish/i.test(msg)) {
        // 認証・課金は通っている(リクエスト自体は受理された)ので利用可能とみなす
        return openai
      } else {
        openAiUnavailable = msg.slice(0, 80)
      }
    }
  }
  try {
    const res = await fetch(`${config.ollama.baseUrl}/api/tags`, {
      signal: AbortSignal.timeout(1500)
    })
    if (!res.ok) return null
    const json = (await res.json()) as { models?: Array<{ name: string }> }
    const names = (json.models ?? []).map((m) => m.name)
    const quality = pickOllamaModel(names, config.ollama.preferred)
    if (!quality) return null
    const fast = pickOllamaModel(names, config.ollama.preferredFast) ?? quality
    return {
      client: new OpenAI({ apiKey: 'ollama', baseURL: `${config.ollama.baseUrl}/v1` }),
      fastModel: fast,
      qualityModel: quality,
      label: `ローカル ${fast}${fast !== quality ? ` / ${quality}` : ''}`,
      local: true,
      provider: 'ollama'
    }
  } catch {
    return null
  }
}

/**
 * ローカルモデルの事前ロード(初回発話の30秒待ちを避ける)。失敗は無視。
 * 品質モデル(数十GB)のロードは高速レーンの初回翻訳を数十秒塞ぐため、
 * 起動直後は高速モデルのみ即時ロードし、品質モデルは90秒遅延させる(E2Eで実測した事故)
 */
export function warmUp(llm: Llm): void {
  if (!llm.local) return
  const warm = (model: string): void =>
    void llm.client.chat.completions
      .create({ model, messages: [{ role: 'user', content: 'hi' }], max_tokens: 1 })
      .catch(() => {})
  // llama-serverはfast/qualityが同一。初回の軽い1トークン呼び出しだけでよい。
  if (llm.provider === 'llama') {
    if (warmedLlamaModels.has(llm.fastModel)) return
    warmedLlamaModels.add(llm.fastModel)
    warm(llm.fastModel)
    return
  }
  warm(llm.fastModel)
  if (llm.qualityModel !== llm.fastModel) {
    setTimeout(() => warm(llm.qualityModel), 90_000)
  }
}

/** S2-3: 優先リストの接頭辞一致で選択、無ければ先頭 */
export function pickOllamaModel(names: string[], preferred: string[]): string | null {
  for (const p of preferred) {
    const hit = names.find((n) => n.startsWith(p))
    if (hit) return hit
  }
  return names[0] ?? null
}

/** S2-4: thinkingモデルの<think>ブロック除去(非ストリーミング用) */
export function stripThink(content: string): string {
  return content.replace(/<think>[\s\S]*?<\/think>/g, '').trim()
}

/** S2-4: ストリーミング版<think>除去。タグがチャンクを跨いでも取りこぼさない */
export async function* stripThinkStream(src: AsyncIterable<string>): AsyncIterable<string> {
  let buf = ''
  let mode: 'detect' | 'in-think' | 'pass' = 'detect'
  for await (const delta of src) {
    if (mode === 'pass') {
      yield delta
      continue
    }
    buf += delta
    if (mode === 'detect') {
      const t = buf.trimStart()
      if (t.length === 0) continue
      if ('<think>'.startsWith(t.slice(0, 7))) {
        if (!t.startsWith('<think>')) continue // まだ '<thi' 等の途中
        mode = 'in-think'
      } else {
        mode = 'pass'
        yield buf
        buf = ''
        continue
      }
    }
    if (mode === 'in-think') {
      const end = buf.indexOf('</think>')
      if (end < 0) continue
      const rest = buf.slice(end + '</think>'.length)
      buf = ''
      mode = 'pass'
      if (rest) yield rest
    }
  }
  if (mode !== 'pass' && buf) {
    const cleaned = stripThink(buf)
    if (cleaned) yield cleaned
  }
}

/** S2-5: LLM応答からJSONを頑健に取り出す(コードフェンス・前置き・think混入に耐える) */
export function parseJsonLoose(content: string): Record<string, unknown> {
  const cleaned = stripThink(content)
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start < 0 || end <= start) return {}
  try {
    return JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>
  } catch {
    return {}
  }
}
