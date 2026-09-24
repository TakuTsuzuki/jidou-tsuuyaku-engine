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
  qualityModel: string // 議事録・プロファイル蒸留(品質優先)
  label: string // UI表示名
  local: boolean // オンデバイス(Apple FM)か
  provider?: 'openai' | 'apple' | 'commercial-metered'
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
  | 'meeting-end' // S60-10 会議終了の判定(処理モードによらず端末内)

/**
 * Edition-neutral injection point for a billed cloud LLM. The provider owns
 * only explicitly declared non-streaming lanes; direct/BYOK detection never
 * interprets a failed managed lookup as permission to contact OpenAI directly.
 */
export interface ManagedCloudLlmProvider {
  owns(lane: LlmLane): boolean
  resolve(lane: LlmLane): Promise<Llm | null>
  retryAvailability(): void
}

/** レーン別のLlmキャッシュ(プロバイダ検出そのものは共有する) */
const cachedByLane = new Map<LlmLane, Llm | null>()
let detectGeneration = 0
let managedCloudLlmProvider: ManagedCloudLlmProvider | null = null
// S61: 起動時の実効モードは常に端末内(Boost は会議単位の意図)。boot 前に読まれても cloud に倒れない
// (監査 2026-09-24 D-5: 旧既定は cloud で、BillingRuntime の boot が local へ上書きするまでの間だけ食い違っていた)
let processingMode: ProcessingMode =
  process.env.JIDO_PROCESSING_MODE === 'cloud' ? 'cloud' : 'local'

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

export function configureManagedCloudLlmProvider(provider: ManagedCloudLlmProvider | null): void {
  managedCloudLlmProvider = provider
  cachedByLane.clear()
  detectGeneration += 1
}

export function invalidateLlmLanes(lanes: readonly LlmLane[]): void {
  for (const lane of lanes) cachedByLane.delete(lane)
  detectGeneration += 1
}

export function getProcessingMode(): ProcessingMode {
  return processingMode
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

/** S60-10: on-device only, whatever the processing mode; no provider message side effects. */
export async function getOnDeviceLlm(lane: LlmLane): Promise<Llm | null> {
  const probe = await probeAppleFm(config.appleFm)
  return probe.available ? appleFmLlm(lane) : null
}

async function detectAppleFm(lane: LlmLane): Promise<Llm | null> {
  const probe = await probeAppleFm(config.appleFm)
  if (!probe.available) {
    localLlmUnavailable = fmReasonMessage(probe.reason)
    return null
  }
  return appleFmLlm(lane)
}

function appleFmLlm(lane: LlmLane): Llm {
  // S30-15/S33-2: レーン専用プロセス(取得は単一マネージャ経由)。生成は遅延なので、
  // 使われないレーンは何も起動しない
  return {
    client: getFmLane(lane).asOpenAi(),
    fastModel: 'apple-fm',
    qualityModel: 'apple-fm',
    label: config.appleFm.label,
    local: true,
    provider: 'apple'
  }
}

async function detect(lane: LlmLane): Promise<Llm | null> {
  openAiUnavailable = null
  localLlmUnavailable = null
  if (processingMode === 'cloud' && managedCloudLlmProvider?.owns(lane)) {
    // A managed lookup is a non-billable capability check. Failure falls back
    // only to the on-device model; Commercial must never escape to BYOK.
    return await managedCloudLlmProvider.resolve(lane) ?? detectAppleFm(lane)
  }
  const apiKey = getOpenAiApiKey()
  const plan = selectLlmPlan(processingMode, apiKey !== null)
  if (plan === 'openai') {
    const openai: Llm = {
      client: new OpenAI({ apiKey: apiKey ?? '' }),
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
  return detectAppleFm(lane)
}

// Compatibility export; pure consumers import jsonOutput without loading the app runtime.
export { stripThink, parseJsonLoose } from './jsonOutput'

/**
 * S76: 詳細議事録 v2 は利用者が生成先を明示的に選ぶ(MINUTES-REBUILD §2)。
 * 会議中の処理モード(Boost)とは独立に解決する。local = Apple FM、cloud = Commercial の計量 relay、
 * 無ければ Personal の OpenAI キー。キーの実効性はここでは試さず、生成時の失敗として返す。
 */
export async function resolveExplicitLlm(backend: 'cloud' | 'local', lane: LlmLane): Promise<Llm | null> {
  if (backend === 'local') return detectAppleFm(lane)
  if (managedCloudLlmProvider?.owns(lane)) return managedCloudLlmProvider.resolve(lane)
  const apiKey = getOpenAiApiKey()
  if (!apiKey) return null
  return {
    client: new OpenAI({ apiKey }),
    fastModel: config.listen.translator.model,
    qualityModel: config.llm.qualityModel,
    label: 'OpenAI',
    local: false,
    provider: 'openai'
  }
}

/** S76-1: クラウド生成を選択肢に出せるか。Personal はキーの有無、Commercial は計量 relay の解決可否 */
export async function cloudMinutesAvailability(): Promise<{ available: boolean; reason?: string }> {
  if (managedCloudLlmProvider?.owns('minutes')) {
    const llm = await managedCloudLlmProvider.resolve('minutes').catch(() => null)
    return llm ? { available: true } : { available: false, reason: 'クラウドの議事録生成は、残高とログインを確認してから使えます' }
  }
  return getOpenAiApiKey() ? { available: true } : { available: false, reason: 'OpenAI の API キーが未設定です' }
}
