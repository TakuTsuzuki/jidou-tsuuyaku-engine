/** P-09 Personal entry: BYOK direct-provider edition. */
export const EDITION = 'personal' as const
export const BUNDLE_MARKER = 'jido-personal-edition'

import { app, dialog, shell } from 'electron'
import { join } from 'node:path'
import { IPC } from '@shared/ipc'
import type { EditionRuntime } from '../editionBridge'
import { PersonalBillingAuthority, type PersonalLegalKind } from './billingAuthority'
import { trustedIpcMain as ipcMain } from '../ipcTrust'

/** P-09: preserves the shared bootstrap shape without importing Commercial code. */
export function createCommercialEdition(_dependencies?: {
  currentLanguageCloudAttempt(): import('@shared/languageProfile').RelayCloudAttemptEpoch | null
  stopActiveMeeting?(): Promise<import('@shared/types').MeetingFinalizationOutcome | void>
  onCreditExpiryFacts?(facts: readonly unknown[]): void
}): EditionRuntime {
  const authority = new PersonalBillingAuthority({
    artifactDirectory: join(app.getPath('userData'), 'personal-legal'),
    openPath: (path) => shell.openPath(path)
  })
  return {
    relay: null,
    llmRelayClient: null,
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
            await dialog.showMessageBox({
              type: 'warning',
              title: '料金・法的文書の更新が必要です',
              message: result.userMessage,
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
