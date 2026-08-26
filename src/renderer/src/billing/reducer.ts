import type {
  BillingState,
  ServerPurchaseState,
  WatcherState
} from './types'

export const BILLING_EVENT_TYPES = [
  'OPEN',
  'SNAPSHOT_LOADING',
  'SNAPSHOT_OK',
  'SNAPSHOT_INVALID',
  'SELECT_PACK',
  'CONFIRM',
  'PERSONAL_UNSUPPORTED',
  'CATALOG_CHANGED',
  'CHECKOUT_READY_NEW',
  'PURCHASE_STATUS_SYNC',
  'SURFACE_CLOSED'
] as const

export interface BillingPurchaseSnapshot {
  activeAttemptId: string | null
  serverPurchase: ServerPurchaseState | null
  watcher: WatcherState
  supportReference: string | null
  localSupportReference: string | null
}

export type BillingEvent =
  | { type: 'OPEN'; surface: 'open_summary' | 'open_recovery' | 'open_purchase' }
  | { type: 'SNAPSHOT_LOADING' }
  | { type: 'SNAPSHOT_OK' }
  | { type: 'SNAPSHOT_INVALID' }
  | { type: 'SELECT_PACK'; snapshotId: string }
  | { type: 'CONFIRM' }
  | { type: 'PERSONAL_UNSUPPORTED' }
  | { type: 'CATALOG_CHANGED'; snapshotId: string }
  | { type: 'CHECKOUT_READY_NEW'; attemptId: string }
  | ({ type: 'PURCHASE_STATUS_SYNC' } & BillingPurchaseSnapshot)
  | { type: 'SURFACE_CLOSED' }

export const BILLING_EFFECT_TYPES = [
  'DEVELOPER_UNKNOWN_EVENT',
  'ANNOUNCE_CREDITED'
] as const

export type BillingEffect =
  | { type: 'DEVELOPER_UNKNOWN_EVENT'; eventType: string }
  | { type: 'ANNOUNCE_CREDITED'; attemptId: string }

export interface BillingTransition {
  state: BillingState
  effects: readonly BillingEffect[]
}

const EVENT_TYPES = new Set<string>(BILLING_EVENT_TYPES)
const SERVER_PURCHASE_STATES = new Set<ServerPurchaseState>([
  'checkout_ready',
  'payment_processing',
  'credited',
  'expired',
  'needs_review'
])
const WATCHER_STATES = new Set<WatcherState>([
  'idle',
  'active',
  'delayed',
  'monitoring_paused',
  'transport_error'
])

export function initialBillingState(): BillingState {
  return {
    surface: 'closed',
    purchaseUi: { kind: 'idle' },
    activeAttemptId: null,
    serverPurchase: null,
    watcher: 'idle',
    relay: 'idle'
  }
}

const noChange = (state: BillingState): BillingTransition => ({ state, effects: [] })
const nonEmpty = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * The sole purchase-status wire adapter. Push payloads, pull responses and manual
 * recheck responses must all enter the reducer through this conversion.
 */
export function purchaseStatusEventFromWire(value: unknown): BillingEvent | null {
  let candidate = value
  if (record(candidate) && 'ok' in candidate) {
    if (candidate.ok !== true) return null
    candidate = candidate.value
  }
  if (!record(candidate)) return null

  const attempt = candidate.purchaseAttemptId
  if (attempt !== null && !nonEmpty(attempt)) return null
  const server = candidate.state
  if (server !== null && !SERVER_PURCHASE_STATES.has(server as ServerPurchaseState)) return null
  const watcher = WATCHER_STATES.has(candidate.watcher as WatcherState)
    ? candidate.watcher as WatcherState
    : 'transport_error'

  return {
    type: 'PURCHASE_STATUS_SYNC',
    activeAttemptId: attempt as string | null,
    serverPurchase: server as ServerPurchaseState | null,
    watcher,
    supportReference: nonEmpty(candidate.supportReference) ? candidate.supportReference : null,
    localSupportReference: nonEmpty(candidate.localSupportReference) ? candidate.localSupportReference : null
  }
}

/** Re-dispatches a gateway-mapped pull/recheck state without replacing reducer state. */
export function billingStateSyncEvent(state: BillingState): BillingEvent {
  const failedReference = state.purchaseUi.kind === 'failed'
    ? state.purchaseUi.localSupportReference
    : null
  return {
    type: 'PURCHASE_STATUS_SYNC',
    activeAttemptId: state.activeAttemptId,
    serverPurchase: state.serverPurchase,
    watcher: state.watcher,
    supportReference: state.serverPurchase === 'needs_review' ? failedReference : null,
    localSupportReference: state.watcher === 'transport_error' ? failedReference : null
  }
}

function syncPurchaseStatus(
  state: BillingState,
  event: Extract<BillingEvent, { type: 'PURCHASE_STATUS_SYNC' }>
): BillingTransition {
  if (event.serverPurchase !== null && !event.activeAttemptId) return noChange(state)

  // The confirmation/opening UI is a local transaction. A background status
  // snapshot updates the orthogonal server axes but cannot dismiss that UI.
  const preserveLocalPurchaseUi = state.purchaseUi.kind === 'confirming' ||
    state.purchaseUi.kind === 'opening_checkout'
  const supportReference = event.serverPurchase === 'needs_review'
    ? event.supportReference ?? 'loc_unavailable'
    : event.localSupportReference ?? 'loc_unavailable'
  const purchaseUi = preserveLocalPurchaseUi
    ? state.purchaseUi
    : event.watcher === 'transport_error' || event.serverPurchase === 'needs_review'
      ? { kind: 'failed' as const, localSupportReference: supportReference }
      : event.activeAttemptId
        ? { kind: 'awaiting_payment' as const, attemptId: event.activeAttemptId }
        : { kind: 'idle' as const }
  const effects: BillingEffect[] = []
  if (event.serverPurchase === 'credited' &&
    event.activeAttemptId !== null &&
    !(state.serverPurchase === 'credited' && state.activeAttemptId === event.activeAttemptId)) {
    effects.push({ type: 'ANNOUNCE_CREDITED', attemptId: event.activeAttemptId })
  }

  return {
    state: {
      ...state,
      purchaseUi,
      activeAttemptId: event.activeAttemptId,
      serverPurchase: event.serverPurchase,
      watcher: event.watcher
    },
    effects
  }
}

/** Pure transition function. Unknown or out-of-state events cannot advance money state. */
export function reduceBillingState(state: BillingState, candidate: BillingEvent | unknown): BillingTransition {
  const eventType = record(candidate) && 'type' in candidate
    ? String(candidate.type)
    : '(missing)'
  if (!EVENT_TYPES.has(eventType)) {
    return {
      state,
      effects: [{ type: 'DEVELOPER_UNKNOWN_EVENT', eventType }]
    }
  }
  const event = candidate as BillingEvent
  switch (event.type) {
    case 'OPEN':
      if (!['open_summary', 'open_recovery', 'open_purchase'].includes(event.surface)) return noChange(state)
      return {
        state: { ...state, surface: event.surface, purchaseUi: { kind: 'loading_snapshot' } },
        effects: []
      }
    case 'SNAPSHOT_LOADING':
      return { state: { ...state, purchaseUi: { kind: 'loading_snapshot' } }, effects: [] }
    case 'SNAPSHOT_OK':
      return state.purchaseUi.kind === 'loading_snapshot'
        ? { state: { ...state, purchaseUi: { kind: 'idle' } }, effects: [] }
        : noChange(state)
    case 'SNAPSHOT_INVALID':
      return state.purchaseUi.kind === 'loading_snapshot'
        ? { state: { ...state, purchaseUi: { kind: 'snapshot_unavailable' } }, effects: [] }
        : noChange(state)
    case 'SELECT_PACK':
      return state.purchaseUi.kind === 'idle' && nonEmpty(event.snapshotId)
        ? { state: { ...state, purchaseUi: { kind: 'confirming', snapshotId: event.snapshotId } }, effects: [] }
        : noChange(state)
    case 'CONFIRM':
      return state.purchaseUi.kind === 'confirming'
        ? { state: { ...state, purchaseUi: { kind: 'opening_checkout', attemptId: null } }, effects: [] }
        : noChange(state)
    case 'PERSONAL_UNSUPPORTED':
      return state.purchaseUi.kind === 'confirming'
        ? { state: { ...state, purchaseUi: { kind: 'unsupported_in_personal' } }, effects: [] }
        : noChange(state)
    case 'CATALOG_CHANGED':
      return state.purchaseUi.kind === 'opening_checkout' && nonEmpty(event.snapshotId)
        ? { state: { ...state, purchaseUi: { kind: 'confirming', snapshotId: event.snapshotId } }, effects: [] }
        : noChange(state)
    case 'CHECKOUT_READY_NEW':
      return state.purchaseUi.kind === 'opening_checkout' && nonEmpty(event.attemptId)
        ? {
            state: {
              ...state,
              purchaseUi: { kind: 'checkout_open', attemptId: event.attemptId },
              activeAttemptId: event.attemptId,
              serverPurchase: 'checkout_ready',
              watcher: 'active'
            },
            effects: []
          }
        : noChange(state)
    case 'PURCHASE_STATUS_SYNC':
      return syncPurchaseStatus(state, event)
    case 'SURFACE_CLOSED':
      return { state: { ...state, surface: 'closed' }, effects: [] }
  }
}

/** Applies one reducer transition and executes every declared effect exactly once. */
export function dispatchBillingEvent(
  state: BillingState,
  event: BillingEvent | unknown,
  executeEffect: (effect: BillingEffect) => void
): BillingTransition {
  const transition = reduceBillingState(state, event)
  transition.effects.forEach((effect) => executeEffect(effect))
  return transition
}
