/** P-09 Personal entry: BYOK direct-provider edition. */
export const EDITION = 'personal' as const

import { app, dialog } from 'electron'
import { openLocalPath } from '../externalOpen'
import { join } from 'node:path'
import { IPC } from '@shared/ipc'
import type { EditionRuntime } from '../editionBridge'
import { PersonalBillingAuthority, type PersonalLegalKind } from './billingAuthority'
import { trustedIpcMain as ipcMain } from '../ipcTrust'
import { loadSettings, scrubLegacyOpenAiApiKey } from '../settings'
import { resolveUiLanguage, uiText } from '@shared/uiLanguage'
import {
  getStoredOpenAiCredentialRevision,
  setOpenAiCredentialAccessBlocked,
  setStoredOpenAiApiKey
} from '../credentials'
import { PersonalCredentialHydrator } from './credentialHydration'
import { personalCredentialReader, writePersonalCredentialInWorker } from './credentialReader'

/**
 * AP-92: Keychain ACLの許可ダイアログ(SecurityAgent)が出ている間にworkerを殺さない。
 * 旧値5秒では人が答える前にSIGKILLされ、保存は必ず「設定を保存できませんでした」、
 * 起動読み出しは必ず`unavailable`になり、再試行のたびにダイアログだけが繰り返された。
 * 許可済みなら1〜2秒で返るので、長い期限は正常経路のコストにならない。
 */
const PERSONAL_CREDENTIAL_TIMEOUT_MS = 120_000
/** S66-5: 利用者の明示再試行。起動時と同じく、許可ダイアログに答える時間を見込む。 */
const PERSONAL_CREDENTIAL_RETRY_TIMEOUT_MS = 120_000

/** P-09: preserves the shared bootstrap shape without importing Commercial code. */
export function createCommercialEdition(_dependencies?: {
  currentLanguageCloudAttempt(): import('@shared/languageProfile').RelayCloudAttemptEpoch | null
  stopActiveMeeting?(): Promise<import('@shared/types').MeetingFinalizationOutcome | void>
  onCreditExpiryFacts?(facts: readonly unknown[]): void
  onAccountCleanupFailed?(): void
  captureManagedLlmEffect?(): {
    isCurrent(): boolean
    idempotencyScope(): {
      readonly accountEpoch: number
      readonly meetingGeneration: number
      readonly meetingId: string
      readonly intentId: string
      readonly relayEpoch: number
    }
  } | null
  onManagedLlmUnavailable?(reason:
    | 'minutes_unavailable'
    | 'quota_exhausted'
    | 'account_blocked'
    | 'provider_unavailable'
  ): void
  uiPreviewFixture?: boolean
}): EditionRuntime {
  const authority = new PersonalBillingAuthority({
    artifactDirectory: join(app.getPath('userData'), 'personal-legal'),
    openPath: (path) => openLocalPath(path)
  })
  const credentialHydrator = new PersonalCredentialHydrator(personalCredentialReader)
  let credentialHydration: Promise<void> | null = null
  let credentialWriteChain: Promise<void> = Promise.resolve()
  let credentialClosed = false
  const activeCredentialWrites = new Set<AbortController>()
  return {
    relay: null,
    managedLlm: null,
    install(): void {
      app.once?.('before-quit', () => {
        // Close admission before aborting active work. Otherwise an already queued
        // write could start a fresh worker after the quit cleanup has run.
        credentialClosed = true
        credentialHydrator.cancel()
        for (const abort of activeCredentialWrites) abort.abort()
        activeCredentialWrites.clear()
      })
      ipcMain.handle(IPC.R2M.PERSONAL_BILLING_LEGAL_OPEN, async (_event, value: unknown) => {
        if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
        const request = value as { kind?: unknown; version?: unknown }
        if (typeof request.kind !== 'string' || typeof request.version !== 'string') return false
        if (!['commercial_transactions', 'terms', 'privacy', 'refund_policy'].includes(request.kind)) return false
        const result = await authority.openLegalDocument(
          request.kind as PersonalLegalKind,
          request.version
        )
        if (result.userMessage) {
          try {
            const language = resolveUiLanguage(
              loadSettings({ deferOpenAiCredential: true }).uiLanguage,
              app.getLocale()
            )
            await dialog.showMessageBox({
              type: 'warning',
              title: uiText(language, '料金・法的文書の更新が必要です', 'Pricing and legal information needs an update'),
              message: uiText(language, result.userMessage, 'Update the app to review the latest pricing and legal information, then try again.'),
              buttons: ['OK'],
              defaultId: 0
            })
          } catch {
            // The renderer still receives false when the document could not be opened.
          }
        }
        return result.opened
      })
    },
    setBillingEventSink(): void {},
    hydrateCredential(options: { retry?: boolean } = {}): Promise<void> {
      if (credentialClosed) return Promise.resolve()
      // S66-5(AP-92): 起動直後の読み出しは非同期(起動を人の操作に縛らない)だが、許可
      // ダイアログが出ていれば答える時間を待つ。利用者が「もう一度読み出す」を押した
      // 再試行だけはmemo化した失敗結果を捨てて引き直す(自動経路は連打しない)。
      if (!options.retry && credentialHydration) return credentialHydration
      const credentialRevision = getStoredOpenAiCredentialRevision()
      credentialHydration = credentialHydrator.hydrate(
        options.retry ? PERSONAL_CREDENTIAL_RETRY_TIMEOUT_MS : PERSONAL_CREDENTIAL_TIMEOUT_MS
      )
        .then((snapshot) => {
          // A user-entered replacement wins over an older Keychain result that arrived late.
          if (snapshot.credentialStatus === 'available' && snapshot.apiKey &&
            getStoredOpenAiCredentialRevision() === credentialRevision) {
            setStoredOpenAiApiKey(snapshot.apiKey)
            scrubLegacyOpenAiApiKey()
            setOpenAiCredentialAccessBlocked(false)
            return
          }
          // `unavailable`(worker失敗・期限切れ=キーチェーン許可待ち)は「未設定」ではない。
          // 取り違えるとUIが「APIキーを入れてください」と、直らない操作を指示する。
          setOpenAiCredentialAccessBlocked(snapshot.credentialStatus === 'unavailable')
        })
      return credentialHydration
    },
    replaceDirectProviderCredential(apiKey: string): Promise<void> {
      if (credentialClosed) {
        return Promise.reject(new Error('personal_credential_worker_closed'))
      }
      credentialHydrator.cancel()
      const write = credentialWriteChain.catch(() => undefined).then(async () => {
        if (credentialClosed) throw new Error('personal_credential_worker_closed')
        const abort = new AbortController()
        activeCredentialWrites.add(abort)
        const timer = setTimeout(() => abort.abort(), PERSONAL_CREDENTIAL_TIMEOUT_MS)
        try {
          await writePersonalCredentialInWorker(apiKey, abort.signal)
          setStoredOpenAiApiKey(apiKey)
          setOpenAiCredentialAccessBlocked(false)
          scrubLegacyOpenAiApiKey()
        } finally {
          clearTimeout(timer)
          activeCredentialWrites.delete(abort)
        }
      })
      credentialWriteChain = write
      return write
    },
    recoverPurchase(): Promise<void> {
      return Promise.resolve()
    },
    handleDeepLink(_: string): Promise<void> {
      return Promise.resolve()
    }
  }
}
