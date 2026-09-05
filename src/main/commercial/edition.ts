/** P-09 Commercial entry. T98/T99 code must remain under src/main/commercial/. */
export const EDITION = 'commercial' as const
export const BUNDLE_MARKER = 'jido-commercial-edition'

import { app, safeStorage, shell } from 'electron'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { IPC } from '@shared/ipc'
import { CommercialController } from './auth'
import type { EditionRuntime } from '../editionBridge'
import { CommercialRelayCoordinator } from './relay/coordinator'
import { COMMERCIAL_CHECKOUT_ALLOWED_HOSTS, commercialRuntimeConfig } from './config'
import {
  CommercialPurchaseCoordinator,
  type PurchasePublicState
} from './billing/purchaseCoordinator'
import { SafeStoragePurchaseStore } from './billing/purchaseStore'
import {
  commercialQuotaMoneySnapshot,
  createCommercialBillingEventPublisher,
  type CommercialBillingEventPublisher,
  wakeRelayAfterCredited
} from './billing/creditRelayBridge'
import type { RelayCloudAttemptEpoch } from '@shared/languageProfile'
import type { MoneySnapshot } from '../../renderer/src/billing/types'
import type { CommercialCreditExpiryFact } from './types'
import type { MeetingFinalizationOutcome } from '@shared/types'
import { resolveCommercialQuotaState } from './billing/quotaState'
import { trustedIpcMain as ipcMain } from '../ipcTrust'
import { CommercialLlmRelayClient } from './llmRelay'

export interface CommercialEditionDependencies {
  currentLanguageCloudAttempt(): RelayCloudAttemptEpoch | null
  stopActiveMeeting?(): Promise<MeetingFinalizationOutcome | void>
  onCreditExpiryFacts?(facts: readonly CommercialCreditExpiryFact[]): void
}

/** Seals watcher admission, drains relay, then commits the auth tombstone. */
export async function logoutCommercialResources(deps: {
  sealAdmission(): void
  disposePurchase(): void
  stopActiveMeeting?(): Promise<MeetingFinalizationOutcome | void>
  stopRelay(): Promise<void>
  commitLogout(): ReturnType<CommercialController['logout']>
  releaseAdmission(): void
  totalDeadlineMs?: number
}) {
  deps.sealAdmission()
  deps.disposePurchase()
  const deadline = Date.now() + (deps.totalDeadlineMs ?? 25_000)
  const failures: string[] = []
  let meetingOutcome: MeetingFinalizationOutcome | undefined
  const stop = async <T>(name: string, operation: (() => Promise<T>) | undefined): Promise<T | undefined> => {
    if (!operation) return
    const remaining = Math.max(0, deadline - Date.now())
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        operation(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('logout-total-deadline-exceeded')), remaining)
        })
      ])
    } catch (error) {
      failures.push(`${name}:${error instanceof Error ? error.message : 'failed'}`)
      return undefined
    } finally {
      if (timer) clearTimeout(timer)
    }
  }
  const stoppedMeeting = await stop('meeting', deps.stopActiveMeeting)
  if (stoppedMeeting) meetingOutcome = stoppedMeeting
  if (meetingOutcome && meetingOutcome.kind !== 'complete') {
    failures.push(`meeting:${meetingOutcome.kind}`)
  }
  await stop('relay', deps.stopRelay)
  // Resource finalization failure never revives an admitted auth session.
  const tombstone = deps.commitLogout()
  deps.releaseAdmission()
  return failures.length > 0 && tombstone.ok
    ? {
        ok: false as const,
        code: 'server_unavailable' as const,
        ...(meetingOutcome && meetingOutcome.kind !== 'complete' ? { meetingOutcome } : {})
      }
    : tombstone
}

/** T98: the only edition-neutral bootstrap bridge into Commercial main code. */
export function createCommercialEdition(dependencies: CommercialEditionDependencies = {
  currentLanguageCloudAttempt: () => null
}): EditionRuntime {
  const controller = new CommercialController()
  const relay = new CommercialRelayCoordinator(controller)
  const llmRelayClient = new CommercialLlmRelayClient(controller)
  let billingEventPublisher: CommercialBillingEventPublisher | null = null
  const publishPurchaseStatus = (state: PurchasePublicState): void => {
    billingEventPublisher?.publish({ type: 'purchase_status', purchase: state })
  }
  const publishMoneySnapshot = (money: MoneySnapshot): void => {
    billingEventPublisher?.publish({ type: 'money_snapshot', money })
  }
  const purchase = new CommercialPurchaseCoordinator({
    api: {
      getCatalog: (signal) => controller.purchaseCatalog(signal),
      createPackCheckout: (request, signal) => controller.createPackPurchase(request, signal),
      getPurchaseStatus: (purchaseAttemptId, signal) => controller.purchaseStatus(purchaseAttemptId, signal)
    },
    store: new SafeStoragePurchaseStore(join(app.getPath('userData'), 'commercial-purchases.bin'), safeStorage),
    accountBinding: () => controller.purchaseAccountBinding(),
    apiOrigin: commercialRuntimeConfig()?.apiUrl ?? 'https://unconfigured.invalid',
    checkoutHosts: COMMERCIAL_CHECKOUT_ALLOWED_HOSTS,
    openExternal: (url) => shell.openExternal(url),
    now: () => Date.now(),
    random: () => Math.random(),
    idempotencyKey: () => randomUUID(),
    localSupportReference: () => `loc_${randomUUID()}`,
    onState: publishPurchaseStatus,
    onCredited: async () => {
      await wakeRelayAfterCredited({
        refreshQuota: async () => {
          const snapshot = commercialQuotaMoneySnapshot(await controller.quota())
          if (!snapshot) throw new Error('invalid_quota_snapshot')
          return snapshot
        },
        publishMoneySnapshot,
        currentCloudAttempt: () => dependencies.currentLanguageCloudAttempt(),
        wakeQuotaRecovery: (attempt) => relay.wakeQuotaRecovery(attempt)
      })
    }
  })
  const ensurePurchaseAccount = async (): Promise<boolean> => {
    if (controller.isAdmissionSealed()) return false
    if (controller.purchaseAccountBinding()) return true
    const refreshed = await controller.refreshAccount()
    const ready = refreshed.ok && controller.purchaseAccountBinding() !== null
    if (ready) purchase.openAdmission()
    return ready
  }
  const refreshAndPublishQuota = async (): Promise<void> => {
    const quota = await controller.quota()
    const snapshot = commercialQuotaMoneySnapshot(quota)
    if (!snapshot) throw new Error('invalid_quota_snapshot')
    publishMoneySnapshot(snapshot)
    if (quota.ok) dependencies.onCreditExpiryFacts?.(quota.value.expiryFacts)
  }
  const logoutResources = () => logoutCommercialResources({
    sealAdmission: () => controller.sealAdmission(),
    disposePurchase: () => purchase.dispose(),
    stopActiveMeeting: dependencies.stopActiveMeeting,
    stopRelay: () => relay.stopMeeting(),
    commitLogout: () => controller.logout(),
    releaseAdmission: () => controller.releaseAdmissionAfterLogout()
  })
  return {
    relay,
    llmRelayClient: llmRelayClient.configured() ? llmRelayClient.asOpenAi() : null,
    setBillingEventSink(sink): void {
      // A newly attached renderer has no prior delivery state, so its first snapshot must pass.
      billingEventPublisher = createCommercialBillingEventPublisher(sink)
    },
    install(): void {
      controller.install()
      ipcMain.handle(IPC.R2M.COMMERCIAL_AUTH_GET, () => ({ ok: true as const, value: controller.authState() }))
      ipcMain.handle(IPC.R2M.COMMERCIAL_LOGIN, () => controller.beginLogin())
      ipcMain.handle(IPC.R2M.COMMERCIAL_LOGOUT, logoutResources)
      ipcMain.handle(IPC.R2M.COMMERCIAL_ACCOUNT_REFRESH, async () => {
        const refreshed = await controller.refreshAccount()
        if (refreshed.ok) {
          purchase.openAdmission()
          await refreshAndPublishQuota().catch(() => undefined)
          await purchase.resume().catch(() => null)
        }
        return refreshed
      })
      ipcMain.handle(IPC.R2M.COMMERCIAL_QUOTA_GET, () => controller.quota())
      ipcMain.handle(IPC.R2M.COMMERCIAL_CATALOG_GET, () => controller.catalog())
      ipcMain.handle(IPC.R2M.COMMERCIAL_CONSENTS_GET, () => controller.consents())
      ipcMain.handle(IPC.R2M.COMMERCIAL_CONSENTS_ACCEPT, (_event, requirements) =>
        controller.acceptConsents(Array.isArray(requirements) ? requirements : [])
      )
      ipcMain.handle(IPC.R2M.COMMERCIAL_ADMISSION_REDEEM, (_event, campaignToken: unknown) =>
        typeof campaignToken === 'string'
          ? controller.redeemAdmission(campaignToken)
          : Promise.resolve({ ok: false as const, code: 'admission_token_invalid' as const })
      )
      ipcMain.handle(IPC.R2M.COMMERCIAL_SUPPORT_CREATE, (_event, value: unknown) => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
          return Promise.resolve({ ok: false as const, code: 'bad_request' as const })
        }
        const input = value as Record<string, unknown>
        if (typeof input.contact !== 'string' ||
          (input.severity !== 'normal' && input.severity !== 'critical') ||
          typeof input.summary !== 'string') {
          return Promise.resolve({ ok: false as const, code: 'bad_request' as const })
        }
        return controller.createSupportTicket({
          contact: input.contact, severity: input.severity, summary: input.summary
        })
      })
      ipcMain.handle(IPC.R2M.COMMERCIAL_SUPPORT_STATUS, (_event, ticketId: unknown) =>
        typeof ticketId === 'string'
          ? controller.supportTicketStatus(ticketId)
          : Promise.resolve({ ok: false as const, code: 'not_found' as const })
      )
      ipcMain.handle(IPC.R2M.COMMERCIAL_ACCOUNT_EXPORT, () => controller.requestAccountExport())
      ipcMain.handle(IPC.R2M.COMMERCIAL_ACCOUNT_DELETE, async (_event, confirmation: unknown) => {
        const requested = await controller.requestAccountDelete(confirmation)
        if (!requested.ok) return requested
        const loggedOut = await logoutResources()
        return loggedOut.ok ? requested : loggedOut
      })
      ipcMain.handle(IPC.R2M.COMMERCIAL_ACCOUNT_DELETE_CANCEL, (_event, confirmation: unknown) =>
        controller.cancelAccountDelete(confirmation)
      )
      ipcMain.handle(IPC.R2M.COMMERCIAL_BILLING_CATALOG, async () => {
        try {
          if (!(await ensurePurchaseAccount())) {
            return { ok: false as const, code: 'stale_token' as const }
          }
          return { ok: true as const, value: await purchase.loadCatalog() }
        } catch {
          return { ok: false as const, code: 'server_unavailable' as const }
        }
      })
      ipcMain.handle(IPC.R2M.COMMERCIAL_BILLING_CONFIRM, (_event, catalogSnapshotId: unknown) =>
        typeof catalogSnapshotId === 'string'
          ? purchase.confirm(catalogSnapshotId)
          : Promise.resolve({ kind: 'temporarily_unavailable' as const, retryable: true as const })
      )
      ipcMain.handle(IPC.R2M.COMMERCIAL_BILLING_STATUS, async () => {
        if (!(await ensurePurchaseAccount())) {
          return { ok: false as const, code: 'stale_token' as const }
        }
        return { ok: true as const, value: await purchase.resume() }
      })
      ipcMain.handle(IPC.R2M.COMMERCIAL_BILLING_RECHECK, () => purchase.recheck())
      ipcMain.handle(IPC.R2M.COMMERCIAL_BILLING_REOPEN, () => purchase.reopenCheckout())
      ipcMain.handle(IPC.R2M.COMMERCIAL_BILLING_LEGAL_OPEN, (_event, value: unknown) => {
        if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
        const request = value as { kind?: unknown; version?: unknown }
        if (typeof request.kind !== 'string' || typeof request.version !== 'string') return false
        if (!['commercial_transactions', 'terms', 'privacy', 'refund_policy'].includes(request.kind)) return false
        return purchase.openLegalDocument(
          request.kind as 'commercial_transactions' | 'terms' | 'privacy' | 'refund_policy',
          request.version
        )
      })
    },
    async hydrateCredential(): Promise<void> {
      await controller.hydrateCredential()
    },
    async recoverPurchase(): Promise<void> {
      if (!(await ensurePurchaseAccount())) return
      await controller.recordAppBootMeasurement()
      await refreshAndPublishQuota().catch(() => undefined)
      await purchase.resume().then(() => undefined).catch(() => undefined)
    },
    async resolveQuotaState(feature, recovery) {
      return resolveCommercialQuotaState(await controller.quota(), feature, recovery)
    },
    handleDeepLink(url: string): Promise<void> {
      try {
        const parsed = new URL(url)
        if (parsed.protocol === 'jidotsuyaku:' && parsed.host === 'purchase' && parsed.pathname === '/return') {
          return ensurePurchaseAccount().then((ready) => {
            if (!ready) return undefined
            return purchase.observeReturn().then(() => undefined)
          })
        }
      } catch {
        return Promise.resolve()
      }
      return controller.handleDeepLink(url).then((result) => {
        if (result.ok) purchase.openAdmission()
      })
    }
  }
}
