/**
 * S39: OpenAI provider credentialの単一取得口。
 *
 * 前提(CORE-0b): Personal/BYOKではGUI保存値を優先し、未設定時だけ開発用envへ
 * フォールバックする。Commercial relay構成ではprovider keyを端末から使うこと自体を
 * 禁止し、保存値・envのどちらが残っていても必ずnullへfail-closedする。
 */

let storedOpenAiApiKey: string | null = null
let relayConfigured = false

function normalized(value: string | undefined | null): string | null {
  const trimmed = value?.trim()
  return trimmed ? trimmed : null
}

/** settings.jsonを読み書きした境界から、現在の保存値を同期する。 */
export function setStoredOpenAiApiKey(value: string): void {
  storedOpenAiApiKey = normalized(value)
}

/** edition bootstrapがrelay構成の有無を一度だけ配線する。 */
export function configureOpenAiCredentials(input: { relayConfigured: boolean }): void {
  relayConfigured = input.relayConfigured
}

/** 全OpenAI直結consumerが使う唯一のprovider key取得口。 */
export function getOpenAiApiKey(): string | null {
  if (relayConfigured) return null
  return storedOpenAiApiKey ?? normalized(process.env.OPENAI_API_KEY)
}
