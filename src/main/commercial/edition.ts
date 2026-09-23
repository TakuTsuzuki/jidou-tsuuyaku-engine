/** P-09 Commercial entry. T98/T99 code must remain under src/main/commercial/. */
export const EDITION = 'commercial' as const

import { app, safeStorage } from 'electron'
import { join } from 'node:path'
import { TokenIntentStore } from './billing/tokenIntentStore'
import { TokenBilling } from './billing/tokenBilling'
import type { BillingBalance } from '@shared/billing/tokenBilling'
import { openExternalUrl } from '../externalOpen'
import { IPC } from '@shared/ipc'
import { CommercialController } from './auth'
import type { EditionRuntime } from '../editionBridge'
import {
  CommercialRelayCoordinator,
  createEffectZeroCommercialRelay
} from './relay/coordinator'
import { commercialRuntimeConfig } from './config'
import { createCommercialBillingEventPublisher, type CommercialBillingEventPublisher } from './billing/creditRelayBridge'
import type { RelayCloudAttemptEpoch } from '@shared/languageProfile'
import type {
  CommercialAccountDeleteReceipt,
  CommercialCreditExpiryFact,
  CommercialResult
} from './types'
import type { MeetingFinalizationOutcome } from '@shared/types'
import type { BoostEntry } from '@shared/processingState'
import { allowedExternalHttpsUrl, trustedIpcMain as ipcMain } from '../ipcTrust'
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

/** Live sale remains closed. Dedicated test purchase is gated separately by a validated test token. */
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
  // S37-A1: the preview starts in the account state named by the e2e env (default signed in).
  const previewStart = uiPreviewFixture ? process.env.JIDO_E2E_COMMERCIAL_UI_PREVIEW_AUTH : undefined
  let previewSignedIn = previewStart === undefined || previewStart === 'signed_in'
  let previewExpired = previewStart === 'expired'
  let previewCredentialUnavailable = previewStart === 'credential_unavailable'
  const previewAuth = () => ({
    ok: true as const,
    value: previewSignedIn
      ? {
          signedIn: true,
          credentialStatus: 'available' as const,
          accountLifecycle: 'active' as const,
          identity: { displayName: 'Aoi Tanaka', email: 'aoi.tanaka@example.com' },
          profile: {
            accountState: 'active',
            plan: 'Boost（UIプレビュー）',
            subscriptionStatus: 'preview',
            nextBillingAt: null,
            featureEntitlements: []
          }
        }
      : {
          signedIn: false,
          credentialStatus: previewCredentialUnavailable ? 'unavailable' as const : 'missing' as const,
          accountLifecycle: 'signed_out' as const,
          profile: null,
          ...(previewExpired ? { signInExpired: true as const } : {})
        }
  })
  const previewQuota = (): { ok: true; value: BillingBalance } => ({ ok: true, value: {
    unit: 'token', scale: 10000, as_of: '2026-09-23T00:00:00Z',
    monthly: { month: '2026-09', tokens_limit_micro: 0, tokens_used_micro: 0, tokens_held_micro: 0,
      uses_limit: 0, uses_used: 0, resets_at: '2026-09-30T15:00:00Z', paid_through: null, status: 'no_subscription' },
    prepaid: { available_micro: 0, held_micro: 0, grants: [] }, rate: { version: 'preview', features: {} }
  } })
  let billingEventPublisher: CommercialBillingEventPublisher | null = null
  const intentStore = new TokenIntentStore(join(app.getPath('userData'), 'commercial-token-purchases'), safeStorage)
  const intentBinding = (): string => {
    const binding = controller.purchaseAccountBinding(), api = commercialRuntimeConfig()?.billing?.apiUrl
    if (!binding || !api) throw new Error('purchase_authority_unavailable')
    return `${api}:${binding}`
  }
  const purchase = new TokenBilling({
    readIntent: () => intentStore.read(intentBinding()),
    writeIntent: (intent) => intentStore.write(intentBinding(), intent),
    request: (path, request) => controller.billingRequest(path, request),
    enabled: () => !uiPreviewFixture && !controller.isAdmissionSealed() &&
      commercialRuntimeConfig()?.billing?.mode === 'test' && controller.authState().signedIn,
    open: async (url) => {
      const allowed = allowedExternalHttpsUrl(url, new Set(['checkout.stripe.com', 'billing.stripe.com']))
      if (!allowed) throw new Error('invalid_billing_url')
      await openExternalUrl(allowed)
    },
    onChange: (snapshot) => billingEventPublisher?.publish({ type: 'token_billing', snapshot })
  })
  // U3 receives this third argument at the next logical start, never during an existing session.
  const startMeeting = relay.startMeeting.bind(relay)
  relay.startMeeting = (meetingId, attempt) => startMeeting(meetingId, attempt, { source: purchase.source })
  const publishAccountInvalidated = (): void => {
    billingEventPublisher?.publish({ type: 'account_invalidated' })
  }
  const refreshAndPublishQuota = async (): Promise<void> => { await purchase.refresh() }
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
  // S37-A1: remembered only to word the account entry ("session expired" vs never signed in).
  let signInExpired = false
  // S37-A1: the last browser callback was rejected; the entry stops waiting and offers a retry.
  let signInFailed = false
  const handleAuthCallback = controller.handleDeepLink.bind(controller)
  controller.handleDeepLink = async (url) => {
    const result = await handleAuthCallback(url)
    if (!result.ok && !controller.authState().signedIn) signInFailed = true
    return result
  }
  controller.setAuthorityLostHandler(async (_reason, generation) => {
    await logoutResources(generation)
    if (!controller.authState().signedIn) signInExpired = true
  })
  const authProjection = () => {
    const state = controller.authState()
    if (state.signedIn) { signInExpired = false; signInFailed = false }
    return state.signedIn ? state : {
      ...state,
      ...(signInExpired ? { signInExpired: true as const } : {}),
      ...(signInFailed ? { signInFailed: true as const } : {})
    }
  }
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
    hasPendingPurchase: () => purchase.snapshot().watching,
    async resolveBoostEntry(): Promise<BoostEntry> {
      // Preview is an effect-zero, internally coherent Commercial fixture.
      // Reading the uninstalled production controller here leaves auth in
      // `loading` forever, so the real BOOST_ENTRY_CHECK IPC can never reach
      // the ready/login/funding branches exposed by the preview snapshot.
      const auth = uiPreviewFixture ? previewAuth().value : controller.authState()
      if (controller.isAdmissionSealed() || auth.credentialStatus === 'loading') {
        // S55/S66-4: yield to the first window; its hydration completion refreshes entry.
        // A resolved checking Promise must not keep the main thread in admission retries.
        return { kind: 'unavailable', reason: 'verification_failed', retry: 'bounded' }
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
      // This is only an entry projection. Relay/server admission remains authoritative.
      const available = purchase.source === 'prepaid'
        ? quota.prepaid.available_micro > 0 : quota.monthly.status === 'active'
      if (!available) return { kind: 'action_required', action: 'add_time', secondaryAction: 'view_plans' }
      return { kind: 'ready', proofRevision: quota.as_of, checkedAt: quota.as_of }

    },
    onRelayUiEvent: event => purchase.onRelayUiEvent(event),
    setBillingEventSink(sink): void {
      // A newly attached renderer has no prior delivery state, so its first snapshot must pass.
      billingEventPublisher = createCommercialBillingEventPublisher(sink)
    },
    install(): void {
      if (!uiPreviewFixture) {
        controller.install()
        app.on('browser-window-focus', () => purchase.observeReturn())
        app.on('activate', () => purchase.observeReturn())
        app.once('before-quit', () => purchase.dispose())
      }
      ipcMain.handle(IPC.R2M.COMMERCIAL_AUTH_GET, () => uiPreviewFixture
        ? previewAuth()
        : { ok: true as const, value: authProjection() })
      ipcMain.handle(IPC.R2M.COMMERCIAL_LOGIN, () => {
        if (!uiPreviewFixture) { purchase.dispose(); signInFailed = false; return controller.beginLogin() }
        previewSignedIn = true
        previewExpired = false
        previewCredentialUnavailable = false
        return Promise.resolve({ ok: true as const, value: undefined })
      })
      ipcMain.handle(IPC.R2M.COMMERCIAL_LOGOUT, async () => {
        if (uiPreviewFixture) {
          await dependencies.stopActiveMeeting?.().catch(() => undefined)
          previewSignedIn = false
          publishAccountInvalidated()
          return { ok: true as const, value: undefined }
        }
        signInExpired = false
        const result = await logoutResources()
        return result
      })
      ipcMain.handle(IPC.R2M.COMMERCIAL_ACCOUNT_REFRESH, async () => {
        if (uiPreviewFixture) return previewAuth()
        const refreshed = await controller.refreshAccount()
        if (refreshed.ok) {
          await refreshAndPublishQuota().catch(() => undefined)
        }
        return refreshed
      })
      ipcMain.handle(IPC.R2M.COMMERCIAL_QUOTA_GET, () => uiPreviewFixture ? previewQuota() : controller.quota())
      ipcMain.handle(IPC.R2M.COMMERCIAL_CATALOG_GET, () => uiPreviewFixture
        ? Promise.resolve({ ok: false as const, code: 'server_unavailable' as const })
        : purchase.catalog())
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
      ipcMain.handle(IPC.R2M.COMMERCIAL_BILLING_CATALOG, () => purchase.catalog())
      ipcMain.handle(IPC.R2M.COMMERCIAL_BILLING_CONFIRM, (_event, sku: unknown) => purchase.checkout(sku))
      ipcMain.handle(IPC.R2M.COMMERCIAL_BILLING_STATUS, () => ({ ok: true, value: purchase.snapshot() }))
      ipcMain.handle(IPC.R2M.COMMERCIAL_BILLING_RECHECK, async () => {
        await purchase.refresh()
        return { ok: true, value: purchase.snapshot() }
      })
      ipcMain.handle(IPC.R2M.COMMERCIAL_BILLING_REOPEN, () => purchase.newPurchase())
      ipcMain.handle(IPC.R2M.COMMERCIAL_BILLING_PORTAL, () => purchase.portal())
      ipcMain.handle(IPC.R2M.COMMERCIAL_BILLING_SOURCE, (_event, source: unknown) => purchase.selectSource(source))
      ipcMain.handle(IPC.R2M.COMMERCIAL_BILLING_LEGAL_OPEN, () => false)

    },
    async hydrateCredential(): Promise<void> {
      if (uiPreviewFixture) return
      await controller.hydrateCredential()
    },
    async recoverPurchase(): Promise<void> {
      if (uiPreviewFixture || !controller.authState().signedIn) return
      purchase.restorePendingIntent()
      await controller.recordAppBootMeasurement()
      await refreshAndPublishQuota()
    },
    async resolveQuotaState() {
      const result = uiPreviewFixture ? previewQuota() : await controller.quota()
      if (!result.ok) return { state: { kind: 'unknown' }, allowance: null }
      const available = purchase.source === 'prepaid'
        ? result.value.prepaid.available_micro > 0 : result.value.monthly.status === 'active'
      return { state: { kind: available ? 'available' : 'exhausted' }, allowance: null }
    },
    handleDeepLink(url: string): Promise<void> {
      if (uiPreviewFixture) return Promise.resolve()
      try {
        const parsed = new URL(url)
        if (parsed.protocol === 'jidotsuyaku:' && parsed.host === 'purchase' && parsed.pathname === '/return') {
          purchase.observeReturn()
          return Promise.resolve()
        }
      } catch {
        return Promise.resolve()
      }
      purchase.dispose()
      return controller.handleDeepLink(url).then(async () => {
        if (controller.authState().signedIn) { purchase.restorePendingIntent(); await purchase.refresh() }
      })
    }
  }
}
