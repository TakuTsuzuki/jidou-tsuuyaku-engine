import OpenAI from 'openai'
import type { ProcessingMode } from '@shared/types'
import { config } from '../config'
import { probeAppleFm } from './appleFm'
import { getFmLane } from '../helperProcesses'
import { getOpenAiApiKey } from '../credentials'

/**
 * LLMの自動選択(S2-3/S30-1): OpenAI(cloud・キー有効) > Apple Foundation Models。
 * 全コンシューマ(翻訳/Rewriter/議事録/プロファイル蒸留)はこの1つのLlmを共有する。
 * ローカルはApple Intelligence一本(旧llama.cpp/Ollamaレーンは削除。復元はgit履歴参照)。
 */
export interface Llm {
  client: OpenAI
  fastModel: string // 翻訳・LiveMinutes(速度優先)
  qualityModel: string // プロファイル蒸留等の非同期処理
  /** S60-4: 議事録専用のqualification済みmodel。旧fixture互換でoptional。 */
  minutesModel?: string
  label: string // UI表示名
  local: boolean // オンデバイス(Apple FM)か
  /** 入力promptのhard上限。未指定=consumer側の事前分割不要。 */
  promptMaxChars?: number
  provider?: 'openai' | 'apple' | 'metered-relay'
}

/**
 * S30-15: LLMの利用レーン。**レーンごとに別のオンデバイスプロセス**を割り当てる。
 * 既定値は用意しない: 新しい消費者が無意識に他レーンへ相乗りして
 * 「重い生成がリアルタイム処理を待たせる」事故(S30-9)を再発させないため、
 * 呼び出し側に明示を強制する
 */
export type LlmLane =
  | 'subtitle' // 相手ch字幕(cloud時のLLM翻訳)
  | 'speak' // 逐次通訳(cloud時のRewriter)
  | 'live' // 同時通訳(cloud専用レーン)
  | 'live-minutes' // 会議中のリアルタイム議事録
  | 'minutes' // 書き出し時の確定議事録
  | 'distill' // 会議後のプロファイル蒸留

/** レーン別のLlmキャッシュ(プロバイダ検出そのものは共有する) */
const cachedByLane = new Map<LlmLane, Llm | null>()
let detectGeneration = 0
let processingMode: ProcessingMode =
  process.env.JIDO_PROCESSING_MODE === 'local' ? 'local' : 'cloud'
let minutesProcessingMode: ProcessingMode =
  process.env.JIDO_PROCESSING_MODE === 'cloud' ? 'cloud' : 'local'
let meteredRelayClient: OpenAI | null = null
let meteredRelayRequiredForMinutes = false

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
  cachedByLane.clear()
  detectGeneration += 1
}

export function getProcessingMode(): ProcessingMode {
  return processingMode
}

/** S60-4: 議事録は通訳全体と独立してlocal既定/cloud opt-inを持つ。 */
export function setMinutesProcessingMode(mode: ProcessingMode): void {
  if (minutesProcessingMode === mode) return
  minutesProcessingMode = mode
  cachedByLane.delete('live-minutes')
  cachedByLane.delete('minutes')
  detectGeneration += 1
}

export function getMinutesProcessingMode(): ProcessingMode {
  return minutesProcessingMode
}

/** Commercial composition injects its JWT-authenticated relay and requires it for cloud minutes. */
export function configureMeteredLlmRelay(client: OpenAI | null, required = false): void {
  if (meteredRelayClient === client && meteredRelayRequiredForMinutes === required) return
  meteredRelayClient = client
  meteredRelayRequiredForMinutes = required
  cachedByLane.delete('live-minutes')
  cachedByLane.delete('minutes')
  detectGeneration += 1
}

export function processingModeForLlmLane(lane: LlmLane): ProcessingMode {
  return lane === 'live-minutes' || lane === 'minutes' ? minutesProcessingMode : processingMode
}

/**
 * S30-15: レーン指定でLLMを得る。localではレーンごとに別のllm-appleプロセスを使う。
 * cloudは従来どおり単一のOpenAIクライアント(ネットワーク越しなので分離不要)。
 */
export async function getLlm(lane: LlmLane, force = false): Promise<Llm | null> {
  if (!force) {
    const cached = cachedByLane.get(lane)
    if (cached !== undefined) return cached
  }
  const generation = ++detectGeneration
  const detected = await detect(lane)
  if (generation === detectGeneration) cachedByLane.set(lane, detected)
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

async function detectAppleFm(lane: LlmLane): Promise<Llm | null> {
  const probe = await probeAppleFm(config.appleFm)
  if (!probe.available) {
    localLlmUnavailable = fmReasonMessage(probe.reason)
    return null
  }
  // S30-15/S33-2: レーン専用プロセス(取得は単一マネージャ経由)。生成は遅延なので、
  // 使われないレーンは何も起動しない
  return {
    client: getFmLane(lane).asOpenAi(),
    fastModel: 'apple-fm',
    qualityModel: 'apple-fm',
    minutesModel: 'apple-fm',
    label: config.appleFm.label,
    local: true,
    promptMaxChars: config.appleFm.maxPromptChars,
    provider: 'apple'
  }
}

async function detect(lane: LlmLane): Promise<Llm | null> {
  openAiUnavailable = null
  localLlmUnavailable = null
  const laneMode = processingModeForLlmLane(lane)
  const isMinutesLane = lane === 'live-minutes' || lane === 'minutes'
  if (laneMode === 'cloud' && isMinutesLane && meteredRelayClient) {
    // A probe would itself consume a metered hold. The actual extraction request
    // is the health check and retains the server's exact error envelope.
    return {
      client: meteredRelayClient,
      fastModel: config.minutes.cloudModel,
      qualityModel: config.minutes.cloudModel,
      minutesModel: config.minutes.cloudModel,
      label: '計量クラウド',
      local: false,
      provider: 'metered-relay'
    }
  }
  if (laneMode === 'cloud' && isMinutesLane && meteredRelayRequiredForMinutes) {
    openAiUnavailable = '計量クラウド議事録が未設定です'
    return null
  }
  const apiKey = getOpenAiApiKey()
  const plan = selectLlmPlan(laneMode, apiKey !== null)
  if (plan === 'openai') {
    const openai: Llm = {
      client: new OpenAI({ apiKey: apiKey ?? '' }),
      fastModel: config.listen.translator.model,
      qualityModel: config.llm.qualityModel,
      minutesModel: config.minutes.cloudModel,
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
  return detectAppleFm(lane)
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
