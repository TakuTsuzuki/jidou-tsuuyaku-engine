import type { BillingState } from './types'

export type BillingEvent =
  | { type: 'OPEN'; surface: 'open_summary' | 'open_recovery' | 'open_purchase' }
  | { type: 'SNAPSHOT_OK' }
  | { type: 'SNAPSHOT_INVALID' }
  | { type: 'SELECT_PACK'; snapshotId: string }
  | { type: 'CONFIRM' }
  | { type: 'PERSONAL_UNSUPPORTED' }
  | { type: 'CATALOG_CHANGED'; snapshotId: string }
  | { type: 'CHECKOUT_READY_NEW'; attemptId: string }
  | { type: 'POST_RESPONSE_LOST' }
  | { type: 'STATUS_CHECKOUT_READY' }
  | { type: 'REOPEN_CHECKOUT' }
  | { type: 'SURFACE_CLOSED' }
  | { type: 'PURCHASE_RETURN_OBSERVED' }
  | { type: 'APP_FOCUSED' }
  | { type: 'STATUS_PROCESSING' }
  | { type: 'STATUS_CREDITED' }
  | { type: 'STATUS_EXPIRED' }
  | { type: 'STATUS_NEEDS_REVIEW'; supportReference: string }
  | { type: 'WATCHER_DELAYED' }
  | { type: 'WATCHER_TIMEOUT' }
  | { type: 'MANUAL_RECHECK' }
  | { type: 'TRANSPORT_ERROR'; localSupportReference: string }
  | { type: 'STATUS_NOT_FOUND'; localSupportReference: string }
  | { type: 'RELAY_CONNECTING' }
  | { type: 'CURRENT_RELAY_READY' }

export type BillingEffect =
  | { type: 'DEVELOPER_UNKNOWN_EVENT'; eventType: string }
  | { type: 'ANNOUNCE_PERSONAL_UNSUPPORTED' }
  | { type: 'POLL_PURCHASE'; attemptId: string }
  | { type: 'REOPEN_CHECKOUT'; attemptId: string }
  | { type: 'REFRESH_QUOTA' }
  | { type: 'ANNOUNCE_CREDITED'; attemptId: string }
  | { type: 'WAKE_RELAY_CANDIDATE'; attemptId: string }
  | { type: 'ANNOUNCE_RELAY_READY' }

export interface BillingTransition {
  state: BillingState
  effects: readonly BillingEffect[]
}

const EVENT_TYPES = new Set<BillingEvent['type']>([
  'OPEN', 'SNAPSHOT_OK', 'SNAPSHOT_INVALID', 'SELECT_PACK', 'CONFIRM',
  'PERSONAL_UNSUPPORTED', 'CATALOG_CHANGED', 'CHECKOUT_READY_NEW',
  'POST_RESPONSE_LOST', 'STATUS_CHECKOUT_READY', 'REOPEN_CHECKOUT',
  'SURFACE_CLOSED', 'PURCHASE_RETURN_OBSERVED', 'APP_FOCUSED',
  'STATUS_PROCESSING', 'STATUS_CREDITED', 'STATUS_EXPIRED',
  'STATUS_NEEDS_REVIEW', 'WATCHER_DELAYED', 'WATCHER_TIMEOUT',
  'MANUAL_RECHECK', 'TRANSPORT_ERROR', 'STATUS_NOT_FOUND',
  'RELAY_CONNECTING', 'CURRENT_RELAY_READY'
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

function poll(state: BillingState): BillingTransition {
  if (!state.activeAttemptId || state.serverPurchase === 'credited' || state.serverPurchase === 'expired') {
    return noChange(state)
  }
  return {
    state: { ...state, watcher: 'active' },
    effects: [{ type: 'POLL_PURCHASE', attemptId: state.activeAttemptId }]
  }
}

function transportError(
  state: BillingState,
  localSupportReference: string
): BillingTransition {
  return {
    state: {
      ...state,
      watcher: 'transport_error',
      purchaseUi: { kind: 'failed', localSupportReference }
    },
    effects: []
  }
}

/** Pure transition function. Unknown or out-of-state events cannot advance money state. */
export function reduceBillingState(state: BillingState, candidate: BillingEvent | unknown): BillingTransition {
  const eventType = typeof candidate === 'object' && candidate !== null && 'type' in candidate
    ? String(candidate.type)
    : '(missing)'
  if (!EVENT_TYPES.has(eventType as BillingEvent['type'])) {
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
        ? {
            state: { ...state, purchaseUi: { kind: 'unsupported_in_personal' } },
            effects: [{ type: 'ANNOUNCE_PERSONAL_UNSUPPORTED' }]
          }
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
    case 'POST_RESPONSE_LOST':
      return noChange(state)
    case 'STATUS_CHECKOUT_READY':
      return state.activeAttemptId
        ? {
            state: {
              ...state,
              serverPurchase: 'checkout_ready',
              purchaseUi: { kind: 'awaiting_payment', attemptId: state.activeAttemptId },
              watcher: 'active'
            },
            effects: []
          }
        : noChange(state)
    case 'REOPEN_CHECKOUT':
      return state.activeAttemptId && state.serverPurchase === 'checkout_ready'
        ? {
            state,
            effects: [{ type: 'REOPEN_CHECKOUT', attemptId: state.activeAttemptId }]
          }
        : noChange(state)
    case 'SURFACE_CLOSED':
      return { state: { ...state, surface: 'closed' }, effects: [] }
    case 'PURCHASE_RETURN_OBSERVED':
    case 'APP_FOCUSED':
      return poll(state)
    case 'STATUS_PROCESSING':
      return state.activeAttemptId
        ? {
            state: {
              ...state,
              serverPurchase: 'payment_processing',
              purchaseUi: { kind: 'awaiting_payment', attemptId: state.activeAttemptId },
              watcher: 'active'
            },
            effects: []
          }
        : noChange(state)
    case 'STATUS_CREDITED':
      if (!state.activeAttemptId || state.serverPurchase === 'credited') return noChange(state)
      return {
        state: { ...state, serverPurchase: 'credited', watcher: 'idle' },
        effects: [
          { type: 'REFRESH_QUOTA' },
          { type: 'ANNOUNCE_CREDITED', attemptId: state.activeAttemptId },
          { type: 'WAKE_RELAY_CANDIDATE', attemptId: state.activeAttemptId }
        ]
      }
    case 'STATUS_EXPIRED':
      return state.activeAttemptId
        ? { state: { ...state, serverPurchase: 'expired', watcher: 'idle' }, effects: [] }
        : noChange(state)
    case 'STATUS_NEEDS_REVIEW':
      return state.activeAttemptId && nonEmpty(event.supportReference)
        ? {
            state: {
              ...state,
              serverPurchase: 'needs_review',
              watcher: 'idle',
              purchaseUi: { kind: 'failed', localSupportReference: event.supportReference }
            },
            effects: []
          }
        : noChange(state)
    case 'WATCHER_DELAYED':
      return state.watcher === 'active'
        ? { state: { ...state, watcher: 'delayed' }, effects: [] }
        : noChange(state)
    case 'WATCHER_TIMEOUT':
      return state.watcher === 'active' || state.watcher === 'delayed'
        ? { state: { ...state, watcher: 'monitoring_paused' }, effects: [] }
        : noChange(state)
    case 'MANUAL_RECHECK':
      return poll(state)
    case 'TRANSPORT_ERROR':
    case 'STATUS_NOT_FOUND':
      return nonEmpty(event.localSupportReference)
        ? transportError(state, event.localSupportReference)
        : noChange(state)
    case 'RELAY_CONNECTING':
      return state.serverPurchase === 'credited'
        ? { state: { ...state, relay: 'reconnecting' }, effects: [] }
        : noChange(state)
    case 'CURRENT_RELAY_READY':
      return state.serverPurchase === 'credited'
        ? {
            state: { ...state, relay: 'ready' },
            effects: state.relay === 'ready' ? [] : [{ type: 'ANNOUNCE_RELAY_READY' }]
          }
        : noChange(state)
  }
}
