/** P-09 Personal entry: BYOK direct-provider edition. */
export const EDITION = 'personal' as const
export const BUNDLE_MARKER = 'jido-personal-edition'

import { app, dialog, shell } from 'electron'
import { join } from 'node:path'
import { IPC } from '@shared/ipc'
import type { EditionRuntime } from '../editionBridge'
import { PersonalBillingAuthority, type PersonalLegalKind } from './billingAuthority'
import { trustedIpcMain as ipcMain } from '../ipcTrust'
import { loadSettings } from '../settings'
import { resolveUiLanguage } from '@shared/uiLanguage'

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
    openPath: (path) => shell.openPath(path)
  })
  return {
    relay: null,
    managedLlm: null,
    install(): void {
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
            const language = resolveUiLanguage(loadSettings().uiLanguage, app.getLocale())
            await dialog.showMessageBox({
              type: 'warning',
              title: language === 'ja' ? '料金・法的文書の更新が必要です' : 'Pricing and legal information needs an update',
              message: language === 'ja'
                ? result.userMessage
                : 'Update the app to review the latest pricing and legal information, then try again.',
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
    hydrateCredential(): Promise<void> {
      return Promise.resolve()
    },
    recoverPurchase(): Promise<void> {
      return Promise.resolve()
    },
    handleDeepLink(_: string): Promise<void> {
      return Promise.resolve()
    }
  }
}
