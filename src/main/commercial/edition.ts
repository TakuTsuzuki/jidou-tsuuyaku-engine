/** P-09 Commercial entry. T98/T99 code must remain under src/main/commercial/. */
export const EDITION = 'commercial' as const

import { app, safeStorage } from 'electron'
import { openExternalUrl } from '../externalOpen'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { IPC } from '@shared/ipc'
import { CommercialController } from './auth'
import type { EditionRuntime } from '../editionBridge'
import {
  CommercialRelayCoordinator,
  createEffectZeroCommercialRelay
} from './relay/coordinator'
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
import type {
  CommercialAccountDeleteReceipt,
  CommercialCreditExpiryFact,
  CommercialResult
} from './types'
import type { MeetingFinalizationOutcome } from '@shared/types'
import type { BoostEntry } from '@shared/processingState'
import { resolveCommercialQuotaState } from './billing/quotaState'
import { trustedIpcMain as ipcMain } from '../ipcTrust'
import { boostEntryFromCommercialError, boostEntryFromConsents } from './boostAdmission'
import {
  CommercialManagedLlmProvider,
  type ManagedLlmEffectLease,
  type ManagedLlmFailureReason
} from './managedLlm'

export interface CommercialEditionDependencies {
  currentLanguageCloudAttempt(): RelayCloudAttemptEpoch | null
  stopActiveMeeting?(): Promise<MeetingFinalizationOutcome | void>
  onCreditExpiryFacts?(facts: readonly CommercialCreditExpiryFact[]): void
  onAccountCleanupFailed?(): void
  captureManagedLlmEffect?(): ManagedLlmEffectLease | null
  onManagedLlmUnavailable?(reason: ManagedLlmFailureReason): void
  /** Non-packaged, test-only renderer preview. No auth, billing, relay, shell or network effects. */
  uiPreviewFixture?: boolean
}

/**
 * Root pricing owner-5 is presentation-only (`runtimeAuthority=false`,
 * `liveSaleAllowed=false`). Until an exact policy-hash binding and the
 * subscription + prepaid runtime exist, no production renderer command may
 * reach catalog checkout or reopen a legacy ¥1,000 session.
 */
export const COMMERCIAL_LIVE_SALE_ALLOWED = false as const

export type CommercialLogoutResult =
  | { ok: true; value: undefined }
  | { ok: false; code: string; meetingOutcome?: MeetingFinalizationOutcome }

/** Seals watcher admission, drains relay, then commits the auth tombstone. */
export async function logoutCommercialResources(deps: {
  sealAdmission(): void
  disposePurchase(): void
  stopActiveMeeting?(): Promise<MeetingFinalizationOutcome | void>
  stopRelay(): Promise<unknown>
  commitLogout(): ReturnType<CommercialController['logout']>
  onAccountInvalidated?(): void
  releaseAdmission(): void
  totalDeadlineMs?: number
}): Promise<CommercialLogoutResult> {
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
  // signed_out is a terminal publication, not a best-effort UI projection.
  // Keep admission sealed and the durable authority available for retry until
  // every meeting/relay cleanup barrier has a receipt.
  if (failures.length > 0) {
    return {
      ok: false as const,
      code: 'server_unavailable' as const,
      ...(meetingOutcome && meetingOutcome.kind !== 'complete' ? { meetingOutcome } : {})
    }
  }
  const tombstone = deps.commitLogout()
  // commitLogout clears the in-memory authority even when its durable
  // tombstone reports degraded persistence. Every renderer must invalidate
  // account, quota and money projections from this single lifecycle owner.
  deps.onAccountInvalidated?.()
  deps.releaseAdmission()
  return tombstone
}

export function preserveAcceptedAccountDeletion(
  accepted: { ok: true; value: CommercialAccountDeleteReceipt },
  localCleanup: CommercialLogoutResult
): CommercialResult<CommercialAccountDeleteReceipt> {
  if (localCleanup.ok) return accepted
  return {
    ok: true,
    value: {
      ...accepted.value,
      localCleanupWarning: {
        code: 'local_cleanup_incomplete',
        ...('meetingOutcome' in localCleanup ? { meetingOutcome: localCleanup.meetingOutcome } : {})
      }
    }
  }
}

export async function requestCommercialAccountDeletion(
  deps: {
    request(confirmation: unknown): Promise<CommercialResult<CommercialAccountDeleteReceipt>>
    logout(): Promise<CommercialLogoutResult>
  },
  confirmation: unknown
): Promise<CommercialResult<CommercialAccountDeleteReceipt>> {
  const accepted = await deps.request(confirmation)
  if (!accepted.ok) return accepted
  return preserveAcceptedAccountDeletion(accepted, await deps.logout())
}

/** T98: the only edition-neutral bootstrap bridge into Commercial main code. */
const BOOST_ENTRY_DEADLINE_MS = 10_000

export function createCommercialEdition(dependencies: CommercialEditionDependencies = {
  currentLanguageCloudAttempt: () => null
}): EditionRuntime {
  const controller = new CommercialController()
  const uiPreviewFixture = dependencies.uiPreviewFixture === true
  const relay = uiPreviewFixture
    ? createEffectZeroCommercialRelay(controller)
    : new CommercialRelayCoordinator(controller)
  const managedLlm = new CommercialManagedLlmProvider({
    controller,
    runtimeConfig: () => uiPreviewFixture
      ? { apiUrl: 'https://commercial-ui-preview.invalid' }
      : commercialRuntimeConfig(),
    currentCloudAttempt: dependencies.currentLanguageCloudAttempt,
    captureEffect: () => dependencies.captureManagedLlmEffect?.() ?? null,
    onUnavailable: (reason) => dependencies.onManagedLlmUnavailable?.(reason),
    preview: uiPreviewFixture
  })
  let previewSignedIn = true
  const previewAuth = () => ({
    ok: true as const,
    value: previewSignedIn
      ? {
          signedIn: true,
          credentialStatus: 'available' as const,
          accountLifecycle: 'active' as const,
          profile: {
            accountState: 'active',
            plan: 'Boost（UIプレビュー）',
            subscriptionStatus: 'preview',
            nextBillingAt: null,
            featureEntitlements: []
          }
        }
      : { signedIn: false, credentialStatus: 'missing' as const, accountLifecycle: 'signed_out' as const, profile: null }
  })
  const previewQuota = () => ({
    ok: true as const,
    value: {
      entitledNow: true,
      blocked: false,
      balanceJpy: 2_000,
      remainingSen: 200_000,
      heldSen: 1_250,
      estimatedSecondsByMode: { listen: 6_000, consecutive: 3_000, simul: 2_000 },
      warnLevelByMode: { listen: 90 as const, consecutive: 10 as const, simul: 5 as const },
      warnLevel: 20 as const,
      computedAt: '2026-09-04T00:00:00Z',
      expiryFacts: []
    }
  })
  let billingEventPublisher: CommercialBillingEventPublisher | null = null
  const publishPurchaseStatus = (state: PurchasePublicState): void => {
    billingEventPublisher?.publish({ type: 'purchase_status', purchase: state })
  }
  const publishMoneySnapshot = (money: MoneySnapshot): void => {
    billingEventPublisher?.publish({ type: 'money_snapshot', money })
  }
  const publishAccountInvalidated = (): void => {
    billingEventPublisher?.publish({ type: 'account_invalidated' })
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
    openExternal: (url) => COMMERCIAL_LIVE_SALE_ALLOWED
      ? openExternalUrl(url)
      : Promise.reject(new Error('commercial_live_sale_disabled')),
    now: () => Date.now(),
    random: () => Math.random(),
    idempotencyKey: () => randomUUID(),
    localSupportReference: () => `loc_${randomUUID()}`,
    saleAllowed: () => COMMERCIAL_LIVE_SALE_ALLOWED,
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
  let logoutFlight: Promise<CommercialLogoutResult> | null = null
  const logoutResources = (expectedGeneration?: number): Promise<CommercialLogoutResult> => {
    // Explicit logout, /api/me stale and relay refresh failure converge here.
    // A concurrent caller joins the same cleanup; an old epoch cannot revoke a
    // later login and an already signed-out account emits no second event.
    if (logoutFlight) return logoutFlight
    if (expectedGeneration !== undefined && expectedGeneration !== controller.authorityGeneration()) {
      return Promise.resolve({ ok: true, value: undefined })
    }
    if (!controller.hasStoredAuthority() && !controller.isAdmissionSealed()) {
      return Promise.resolve({ ok: true, value: undefined })
    }
    const operation = logoutCommercialResources({
      sealAdmission: () => controller.sealAdmission(),
      disposePurchase: () => purchase.dispose(),
      stopActiveMeeting: dependencies.stopActiveMeeting,
      stopRelay: () => relay.stopMeeting(),
      commitLogout: () => controller.logout(),
      onAccountInvalidated: publishAccountInvalidated,
      releaseAdmission: () => controller.releaseAdmissionAfterLogout()
    })
    logoutFlight = operation
    void operation.then((result) => {
      if (!result.ok) dependencies.onAccountCleanupFailed?.()
    })
    void operation.finally(() => {
      if (logoutFlight === operation) logoutFlight = null
    })
    return operation
  }
  controller.setAuthorityLostHandler(async (_reason, generation) => {
    await logoutResources(generation)
  })
  // AP-94 (C-7): 入場判定の fetch は無期限にしない(undici 既定 ~300s の間 boost_admitting=busy が残る)。
  const boundedEntryCall = async <T>(operation: Promise<T>): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        operation,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error('boost_entry_deadline_exceeded')), BOOST_ENTRY_DEADLINE_MS)
          timer.unref?.()
        })
      ])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }
  return {
    relay,
    managedLlm,
    authorityGeneration: () => controller.authorityGeneration(),
    retryAccountCleanup: () => logoutResources().then(() => undefined),
    hasPendingPurchase: () => purchase.hasPendingAttempt(),
    async resolveBoostEntry(): Promise<BoostEntry> {
      // Preview is an effect-zero, internally coherent Commercial fixture.
      // Reading the uninstalled production controller here leaves auth in
      // `loading` forever, so the real BOOST_ENTRY_CHECK IPC can never reach
      // the ready/login/funding branches exposed by the preview snapshot.
      const auth = uiPreviewFixture ? previewAuth().value : controller.authState()
      if (controller.isAdmissionSealed() || auth.credentialStatus === 'loading') {
        return { kind: 'checking' }
      }
      if (!auth.signedIn) return { kind: 'action_required', action: 'login' }
      let consents: Awaited<ReturnType<typeof controller.consents>>
      try {
        consents = uiPreviewFixture
          ? { ok: true as const, value: [] }
          : await boundedEntryCall(controller.consents())
      } catch {
        return { kind: 'unavailable', reason: 'verification_failed', retry: 'manual' }
      }
      if (!consents.ok) return boostEntryFromCommercialError(consents.code)
      const consentEntry = boostEntryFromConsents(consents.value)
      if (consentEntry) return consentEntry
      let result: Awaited<ReturnType<typeof controller.quota>>
      try {
        result = uiPreviewFixture ? previewQuota() : await boundedEntryCall(controller.quota())
      } catch {
        return { kind: 'unavailable', reason: 'verification_failed', retry: 'manual' }
      }
      if (!result.ok) return boostEntryFromCommercialError(result.code)
      const quota = result.value
      const seconds = quota.estimatedSecondsByMode.listen
      if (!Number.isFinite(seconds) || seconds < 0 || !Number.isFinite(Date.parse(quota.computedAt))) {
        return { kind: 'unavailable', reason: 'verification_failed', retry: 'manual' }
      }
      if (quota.blocked) return { kind: 'action_required', action: 'contact_support' }
      if (!quota.entitledNow || seconds <= 0) {
        return { kind: 'action_required', action: 'add_time', secondaryAction: 'view_plans' }
      }
      return {
        kind: 'ready',
        proofRevision: `${quota.computedAt}:${quota.remainingSen}`,
        checkedAt: quota.computedAt
      }
    },
    setBillingEventSink(sink): void {
      // A newly attached renderer has no prior delivery state, so its first snapshot must pass.
      billingEventPublisher = createCommercialBillingEventPublisher(sink)
    },
    install(): void {
      if (!uiPreviewFixture) controller.install()
      ipcMain.handle(IPC.R2M.COMMERCIAL_AUTH_GET, () => uiPreviewFixture
        ? previewAuth()
        : { ok: true as const, value: controller.authState() })
      ipcMain.handle(IPC.R2M.COMMERCIAL_LOGIN, () => {
        if (!uiPreviewFixture) return controller.beginLogin()
        previewSignedIn = true
        return Promise.resolve({ ok: true as const, value: undefined })
      })
      ipcMain.handle(IPC.R2M.COMMERCIAL_LOGOUT, async () => {
        if (uiPreviewFixture) {
          await dependencies.stopActiveMeeting?.().catch(() => undefined)
          previewSignedIn = false
          publishAccountInvalidated()
          return { ok: true as const, value: undefined }
        }
        const result = await logoutResources()
        return result
      })
      ipcMain.handle(IPC.R2M.COMMERCIAL_ACCOUNT_REFRESH, async () => {
        if (uiPreviewFixture) return previewAuth()
        const refreshed = await controller.refreshAccount()
        if (refreshed.ok) {
          purchase.openAdmission()
          await refreshAndPublishQuota().catch(() => undefined)
          if (COMMERCIAL_LIVE_SALE_ALLOWED) await purchase.resume().catch(() => null)
        }
        return refreshed
      })
      ipcMain.handle(IPC.R2M.COMMERCIAL_QUOTA_GET, () => uiPreviewFixture ? previewQuota() : controller.quota())
      ipcMain.handle(IPC.R2M.COMMERCIAL_CATALOG_GET, () => uiPreviewFixture || !COMMERCIAL_LIVE_SALE_ALLOWED
        ? Promise.resolve({ ok: false as const, code: 'server_unavailable' as const })
        : controller.catalog())
      ipcMain.handle(IPC.R2M.COMMERCIAL_CONSENTS_GET, () => uiPreviewFixture
        ? Promise.resolve({ ok: true as const, value: [] })
        : controller.consents())
      ipcMain.handle(IPC.R2M.COMMERCIAL_CONSENTS_ACCEPT, (_event, requirements) =>
        uiPreviewFixture
          ? Promise.resolve({ ok: false as const, code: 'server_unavailable' as const })
          : controller.acceptConsents(Array.isArray(requirements) ? requirements : [])
      )
      ipcMain.handle(IPC.R2M.COMMERCIAL_ADMISSION_REDEEM, (_event, campaignToken: unknown) =>
        uiPreviewFixture
          ? Promise.resolve({ ok: false as const, code: 'admission_campaign_inactive' as const })
          : typeof campaignToken === 'string'
          ? controller.redeemAdmission(campaignToken)
          : Promise.resolve({ ok: false as const, code: 'admission_token_invalid' as const })
      )
      ipcMain.handle(IPC.R2M.COMMERCIAL_SUPPORT_CREATE, (_event, value: unknown) => {
        if (uiPreviewFixture) return Promise.resolve({ ok: false as const, code: 'server_unavailable' as const })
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
        uiPreviewFixture
          ? Promise.resolve({ ok: false as const, code: 'server_unavailable' as const })
          : typeof ticketId === 'string'
          ? controller.supportTicketStatus(ticketId)
          : Promise.resolve({ ok: false as const, code: 'not_found' as const })
      )
      ipcMain.handle(IPC.R2M.COMMERCIAL_ACCOUNT_EXPORT, () => uiPreviewFixture
        ? Promise.resolve({ ok: false as const, code: 'server_unavailable' as const })
        : controller.requestAccountExport())
      ipcMain.handle(IPC.R2M.COMMERCIAL_ACCOUNT_DELETE, async (_event, confirmation: unknown) => {
        if (uiPreviewFixture) return { ok: false as const, code: 'server_unavailable' as const }
        return requestCommercialAccountDeletion({
          request: (value) => controller.requestAccountDelete(value),
          logout: logoutResources
        }, confirmation)
      })
      ipcMain.handle(IPC.R2M.COMMERCIAL_ACCOUNT_DELETE_CANCEL, (_event, confirmation: unknown) =>
        uiPreviewFixture
          ? Promise.resolve({ ok: false as const, code: 'server_unavailable' as const })
          : controller.cancelAccountDelete(confirmation)
      )
      ipcMain.handle(IPC.R2M.COMMERCIAL_BILLING_CATALOG, async () => {
        if (uiPreviewFixture || !COMMERCIAL_LIVE_SALE_ALLOWED) {
          return { ok: false as const, code: 'server_unavailable' as const }
        }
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
        uiPreviewFixture || !COMMERCIAL_LIVE_SALE_ALLOWED
          ? Promise.resolve({ kind: 'temporarily_unavailable' as const, retryable: false as const })
          : typeof catalogSnapshotId === 'string'
          ? purchase.confirm(catalogSnapshotId)
          : Promise.resolve({ kind: 'temporarily_unavailable' as const, retryable: true as const })
      )
      ipcMain.handle(IPC.R2M.COMMERCIAL_BILLING_STATUS, async () => {
        if (uiPreviewFixture || !COMMERCIAL_LIVE_SALE_ALLOWED) {
          return { ok: false as const, code: 'server_unavailable' as const }
        }
        if (!(await ensurePurchaseAccount())) {
          return { ok: false as const, code: 'stale_token' as const }
        }
        return { ok: true as const, value: await purchase.resume() }
      })
      ipcMain.handle(IPC.R2M.COMMERCIAL_BILLING_RECHECK, () => uiPreviewFixture || !COMMERCIAL_LIVE_SALE_ALLOWED
        ? Promise.resolve({ kind: 'temporarily_unavailable' as const, retryable: false as const })
        : purchase.recheck())
      ipcMain.handle(IPC.R2M.COMMERCIAL_BILLING_REOPEN, () => uiPreviewFixture
        || !COMMERCIAL_LIVE_SALE_ALLOWED
        ? Promise.resolve({ kind: 'temporarily_unavailable' as const, retryable: false as const })
        : purchase.reopenCheckout())
      ipcMain.handle(IPC.R2M.COMMERCIAL_BILLING_LEGAL_OPEN, (_event, value: unknown) => {
        if (uiPreviewFixture || !COMMERCIAL_LIVE_SALE_ALLOWED) return false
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
      if (uiPreviewFixture) return
      await controller.hydrateCredential()
    },
    async recoverPurchase(): Promise<void> {
      if (uiPreviewFixture) {
        const quota = previewQuota().value
        publishMoneySnapshot({
          kind: 'commercial_balance',
          balanceJpy: quota.balanceJpy,
          heldSen: quota.heldSen,
          estimatedSecondsByMode: quota.estimatedSecondsByMode,
          warnLevelByMode: {
            ...quota.warnLevelByMode
          },
          freshness: { kind: 'fresh', computedAt: quota.computedAt }
        })
        return
      }
      if (!(await ensurePurchaseAccount())) return
      await controller.recordAppBootMeasurement()
      await refreshAndPublishQuota().catch(() => undefined)
      if (COMMERCIAL_LIVE_SALE_ALLOWED) {
        await purchase.resume().then(() => undefined).catch(() => undefined)
      }
    },
    async resolveQuotaState(feature, recovery) {
      const result = uiPreviewFixture ? previewQuota() : await controller.quota()
      const state = resolveCommercialQuotaState(result, feature, recovery)
      if (!result.ok || (state.kind !== 'available' && state.kind !== 'warning')) {
        return { state, allowance: null }
      }
      const seconds = feature === 'simultaneous'
        ? result.value.estimatedSecondsByMode.simul
        : feature === 'consecutive'
          ? result.value.estimatedSecondsByMode.consecutive
          : result.value.estimatedSecondsByMode.listen
      return {
        state,
        allowance: { remainingSeconds: seconds, computedAt: result.value.computedAt }
      }
    },
    handleDeepLink(url: string): Promise<void> {
      if (uiPreviewFixture) return Promise.resolve()
      try {
        const parsed = new URL(url)
        if (parsed.protocol === 'jidotsuyaku:' && parsed.host === 'purchase' && parsed.pathname === '/return') {
          if (!COMMERCIAL_LIVE_SALE_ALLOWED) return Promise.resolve()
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
