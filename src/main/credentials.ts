/**
 * S39: OpenAI provider credentialの単一取得口。
 *
 * 前提(CORE-0b): Personal/BYOKではGUI保存値を優先し、未設定時だけ開発用envへ
 * フォールバックする。Commercial relay構成ではprovider keyを端末から使うこと自体を
 * 禁止し、保存値・envのどちらが残っていても必ずnullへfail-closedする。
 */

let storedOpenAiApiKey: string | null = null
let relayConfigured = false
let storedCredentialRevision = 0
let credentialAccessBlocked = false

function normalized(value: string | undefined | null): string | null {
  const trimmed = value?.trim()
  return trimmed ? trimmed : null
}

/** settings.jsonを読み書きした境界から、現在の保存値を同期する。 */
export function setStoredOpenAiApiKey(value: string): void {
  storedOpenAiApiKey = normalized(value)
  storedCredentialRevision++
  credentialAccessBlocked = false
}

/**
 * Keychainから隔離取得した値だけをsettingsの非blocking読取へ戻す。
 * env fallbackやrelay判定は混ぜない。
 */
export function getStoredOpenAiApiKey(): string | null {
  return storedOpenAiApiKey
}

/** Personal credential workerの後着結果を、明示保存より古い世代として棄却する。 */
export function getStoredOpenAiCredentialRevision(): number {
  return storedCredentialRevision
}

/**
 * S66-5(AP-91): 「保存済みキーをOSから読み出せなかった」事実。未設定(missing)と混ぜない。
 * 読み出し成功・キー保存・キー削除で必ず解除する。
 */
export function setOpenAiCredentialAccessBlocked(blocked: boolean): void {
  credentialAccessBlocked = blocked
}

/** 保存済みキーが在るのに読めていない間だけ true。 */
export function isOpenAiCredentialAccessBlocked(): boolean {
  return !relayConfigured && credentialAccessBlocked && storedOpenAiApiKey === null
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
