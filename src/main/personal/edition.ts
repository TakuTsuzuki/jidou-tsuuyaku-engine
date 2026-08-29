/** P-09 Personal entry: BYOK direct-provider edition. */
export const EDITION = 'personal' as const
export const BUNDLE_MARKER = 'jido-personal-edition'

import { app, shell } from 'electron'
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
    install(): void {
      ipcMain.handle(IPC.R2M.PERSONAL_BILLING_LEGAL_OPEN, (_event, value: unknown) => {
        if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
        const request = value as { kind?: unknown; version?: unknown }
        if (typeof request.kind !== 'string' || typeof request.version !== 'string') return false
        if (!['commercial_transactions', 'terms', 'privacy', 'refund_policy'].includes(request.kind)) return false
        return authority.openLegalDocument(request.kind as PersonalLegalKind, request.version)
      })
    },
    setBillingEventSink(): void {},
    recoverPurchase(): Promise<void> {
      return Promise.resolve()
    },
    handleDeepLink(_: string): Promise<void> {
      return Promise.resolve()
    }
  }
}
