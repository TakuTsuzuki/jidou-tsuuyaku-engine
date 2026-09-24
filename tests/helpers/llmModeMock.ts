/**
 * src/main/pipeline/llm の**状態を持つ**モック(実行時探索器用)。
 * `vi.mock('../../src/main/pipeline/llm', () => import('../helpers/llmModeMock'))`
 *
 * - getProcessingMode/setProcessingMode は本物と同じ意味(BoostRuntime.applyProcessingMode が書く)。
 * - getLlm は「plan」で結果を切り替える: cloud(OpenAI 相当) / local(probe 失敗→Apple FM 縮退) /
 *   delayed(仮想時計で delayMs 後に cloud) / none(LLM 無し)。実装の detect() が取りうる結果の等価クラス。
 */
import type { ProcessingMode } from '../../src/shared/types'
import type { Llm, LlmLane } from '../../src/main/pipeline/llm'

export type LlmPlanKnob = 'cloud' | 'local' | 'delayed' | 'none'

let mode: ProcessingMode = 'local'
let plan: LlmPlanKnob = 'cloud'
let delayMs = 3_000

const CLOUD = { client: {} as never, fastModel: 'fast', qualityModel: 'quality', label: 'OpenAI', local: false, provider: 'openai' } as unknown as Llm
const LOCAL = { client: {} as never, fastModel: 'fast', qualityModel: 'quality', label: 'Apple Intelligence', local: true, provider: 'apple-fm' } as unknown as Llm

export function getProcessingMode(): ProcessingMode { return mode }
export function setProcessingMode(next: ProcessingMode): void { mode = next }
export function selectLlmPlan(current: ProcessingMode, hasOpenAiKey: boolean): 'openai' | 'apple-fm' {
  return current === 'local' ? 'apple-fm' : hasOpenAiKey ? 'openai' : 'apple-fm'
}
export function configureManagedCloudLlmProvider(): void { /* Personal */ }
export function invalidateLlmLanes(): void { /* noop */ }
export function warmUp(): void { /* noop */ }
export function fmReasonMessage(reason: string | undefined): string { return reason ?? '' }
export function openAiUnavailableReason(): string | null { return mode === 'cloud' && plan === 'local' ? 'probe failed' : null }
export function localLlmUnavailableReason(): string | null { return null }
export function stripThink(text: string): string { return text }
export function parseJsonLoose(text: string): unknown { return JSON.parse(text) }

export async function getLlm(_lane: LlmLane, _force = false): Promise<Llm | null> {
  if (mode === 'local') return LOCAL
  switch (plan) {
    case 'cloud': return CLOUD
    case 'local': return LOCAL
    case 'none': return null
    case 'delayed':
      await new Promise<void>((resolve) => setTimeout(resolve, delayMs))
      return CLOUD
  }
}

export function setLlmPlan(next: LlmPlanKnob, delay = 3_000): void { plan = next; delayMs = delay }
export function llmPlan(): LlmPlanKnob { return plan }
export function resetLlmModeMock(): void { mode = 'local'; plan = 'cloud'; delayMs = 3_000 }
