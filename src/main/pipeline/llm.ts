import OpenAI from 'openai'
import type { ProcessingMode } from '@shared/types'
import { config } from '../config'
import { AppleFmClient, probeAppleFm } from './appleFm'

/**
 * LLMの自動選択(S2-3/S30-1): OpenAI(cloud・キー有効) > Apple Foundation Models。
 * 全コンシューマ(翻訳/Rewriter/議事録/プロファイル蒸留)はこの1つのLlmを共有する。
 * ローカルはApple Intelligence一本(旧llama.cpp/Ollamaレーンは削除。復元はgit履歴参照)。
 */
export interface Llm {
  client: OpenAI
  fastModel: string // 翻訳・LiveMinutes(速度優先)
  qualityModel: string // 議事録・プロファイル蒸留(品質優先)
  label: string // UI表示名
  local: boolean // オンデバイス(Apple FM)か
  provider?: 'openai' | 'apple'
}

let cached: Llm | null | undefined
let detectGeneration = 0
let fmClient: AppleFmClient | null = null
let processingMode: ProcessingMode =
  process.env.JIDO_PROCESSING_MODE === 'local' ? 'local' : 'cloud'

export type LlmPlan = 'openai' | 'apple-fm'

/** S20-2/S30-1: プロバイダ選択の第一分岐。local・キー無しはApple FM一本。 */
export function selectLlmPlan(mode: ProcessingMode, hasOpenAiKey: boolean): LlmPlan {
  if (mode === 'local') return 'apple-fm'
  return hasOpenAiKey ? 'openai' : 'apple-fm'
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

/** S30-1: Apple Intelligence不可理由→ユーザー向けガイダンス */
export function fmReasonMessage(reason: string | undefined): string {
  switch (reason) {
    case 'appleIntelligenceNotEnabled':
      return 'Apple Intelligenceが無効です(システム設定 > Apple IntelligenceとSiri で有効化)'
    case 'modelNotReady':
      return 'Apple Intelligenceのモデルを準備中です(ダウンロード完了までお待ちください)'
    case 'deviceNotEligible':
      return 'このMacはApple Intelligence非対応です'
    case 'osTooOld':
      return 'Apple IntelligenceにはmacOS 26以降が必要です'
    default:
      return `Apple Intelligenceを利用できません(${reason ?? '不明'})`
  }
}

async function detectAppleFm(): Promise<Llm | null> {
  const probe = await probeAppleFm(config.appleFm)
  if (!probe.available) {
    localLlmUnavailable = fmReasonMessage(probe.reason)
    return null
  }
  fmClient ??= new AppleFmClient(config.appleFm)
  return {
    client: fmClient.asOpenAi(),
    fastModel: 'apple-fm',
    qualityModel: 'apple-fm',
    label: config.appleFm.label,
    local: true,
    provider: 'apple'
  }
}

async function detect(): Promise<Llm | null> {
  openAiUnavailable = null
  localLlmUnavailable = null
  const plan = selectLlmPlan(processingMode, !!process.env.OPENAI_API_KEY)
  if (plan === 'openai') {
    const openai: Llm = {
      client: new OpenAI({ apiKey: process.env.OPENAI_API_KEY }),
      fastModel: config.listen.translator.model,
      qualityModel: config.llm.qualityModel,
      label: 'OpenAI',
      local: false,
      provider: 'openai'
    }
    // S2-6: キーの実効性を小さな実呼び出しで検証。無効キー・クレジット切れ等は
    // キーがあってもApple FMへフォールバックする(実地で翻訳全滅事故になったため)。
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
  return detectAppleFm()
}

/** S2-4: thinkingモデル時代の<think>除去。FM/OpenAIでは実質no-opだがJSON抽出の保険に残す */
export function stripThink(content: string): string {
  return content.replace(/<think>[\s\S]*?<\/think>/g, '').trim()
}

/** S2-5: LLM応答からJSONを頑健に取り出す(コードフェンス・前置き混入に耐える) */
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
