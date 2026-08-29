import type { EpochRegistry, EpochToken } from './epoch'
import type { InMemoryResidualLedger, ResidualEffect, SafeResidualCode } from './residualLedger'

export type EffectPermitState = 'reserved' | 'consuming' | 'consumed' | 'settled' | 'released'
export type EffectTerminalOutcome = Readonly<{ outcomeId: string; kind: 'completed' | 'rejected' | 'cancelled' | 'compensated'; committedAtMs: number }>
export type EffectOpenRecord = Readonly<{ effectId: string; permitId: string; scopeId: string; owner: EpochToken; bytes: number; items: number }>
export type EffectOpenAttemptResult = { kind: 'completed'; result: 'opened' | 'already-identical' | 'conflict' } | { kind: 'confirmed-not-open' } | { kind: 'outcome-unknown' }
export interface EffectSettlementLedger {
  openConsumed(record: EffectOpenRecord): Promise<EffectOpenAttemptResult>
  commitTerminal(effectId: string, outcome: EffectTerminalOutcome): Promise<void>
  unsettled(scopeId: string): Promise<readonly string[]>
}
export type TaskSpec = Readonly<{
  name: string
  phase: 'abort-nonessential' | 'source-quiesce' | 'data-drain' | 'recording-finalize' | 'artifact-finalize'
  dependsOn: readonly string[]
  shutdown: { kind: 'must-flush'; requestFlush: () => void | Promise<void> } | { kind: 'abortable' }
}>
export type OperationScopeSpec = Readonly<{ totalDeadlineMs: number; closeDeadlineMs: number; queueBudget: { bytes: number; items: number } }>

export type QueueAdmission = { kind: 'admitted'; permit: EffectPermit } | { kind: 'backpressure'; reason: 'byte-limit' | 'item-limit'; retryable: boolean; blockerTasks: readonly string[] } | { kind: 'closed'; scopeId: string } | { kind: 'epoch-invalid'; owner: EpochToken }
export interface ConsumedEffectTicket {
  readonly effectId: string
  readonly state: 'consumed' | 'settled'
  settle(outcome: EffectTerminalOutcome): Promise<{ ok: true; state: 'settled' } | { ok: false; reason: 'already-terminal' | 'ledger-commit-failed' }>
}
export interface EffectPermit {
  readonly permitId: string
  readonly effectId: string
  readonly state: EffectPermitState
  consume(): Promise<{ ok: true; ticket: ConsumedEffectTicket } | { ok: false; reason: 'already-consuming' | 'already-consumed' | 'released' | 'epoch-invalid' | 'scope-closed' | 'ledger-not-opened' | 'ledger-conflict' | 'reconcile-required' }>
  release(): { ok: true; state: 'released' } | { ok: false; reason: 'consume-in-progress' | 'already-consumed' | 'already-terminal' }
}
export type ScopeCloseReport = Readonly<{ outcome: 'flushed' | 'timeout-incomplete'; completedTasks: readonly string[]; timedOutTasks: readonly string[]; unresolvedConsumingEffectIds: readonly string[]; unsettledConsumedEffectIds: readonly string[]; releasedPermitIds: readonly string[]; residual: readonly ResidualEffect[] }>

const PHASE_ORDER: readonly TaskSpec['phase'][] = ['abort-nonessential', 'source-quiesce', 'data-drain', 'recording-finalize', 'artifact-finalize']

class Permit implements EffectPermit {
  private current: EffectPermitState = 'reserved'
  private ticket: Ticket | null = null
  constructor(readonly permitId: string, readonly effectId: string, private readonly scope: Scope, readonly taskName: string, readonly bytes: number, readonly items: number) {}
  get state() { return this.current }
  async consume(): Promise<{ ok: true; ticket: ConsumedEffectTicket } | { ok: false; reason: 'already-consuming' | 'already-consumed' | 'released' | 'epoch-invalid' | 'scope-closed' | 'ledger-not-opened' | 'ledger-conflict' | 'reconcile-required' }> {
    if (this.current === 'consuming') return { ok: false, reason: 'already-consuming' }
    if (this.current === 'consumed' || this.current === 'settled') return { ok: false, reason: 'already-consumed' }
    if (this.current === 'released') return { ok: false, reason: 'released' }
    if (!this.scope.canConsumeReserved()) return { ok: false, reason: 'epoch-invalid' }
    this.current = 'consuming'
    const opened = await this.scope.ledger.openConsumed({ effectId: this.effectId, permitId: this.permitId, scopeId: this.scope.id, owner: this.scope.owner, bytes: this.bytes, items: this.items })
    if (opened.kind === 'confirmed-not-open') { this.current = 'reserved'; return { ok: false, reason: 'ledger-not-opened' } }
    if (opened.kind === 'outcome-unknown') return { ok: false, reason: 'reconcile-required' }
    if (opened.result === 'conflict') return { ok: false, reason: 'ledger-conflict' }
    this.current = 'consumed'
    this.ticket = new Ticket(this)
    return { ok: true, ticket: this.ticket }
  }
  release() {
    if (this.current === 'consuming') return { ok: false as const, reason: 'consume-in-progress' as const }
    if (this.current === 'consumed') return { ok: false as const, reason: 'already-consumed' as const }
    if (this.current === 'settled' || this.current === 'released') return { ok: false as const, reason: 'already-terminal' as const }
    this.current = 'released'; this.scope.releaseCapacity(this); return { ok: true as const, state: 'released' as const }
  }
  async settle(outcome: EffectTerminalOutcome) {
    if (this.current !== 'consumed') return { ok: false as const, reason: 'already-terminal' as const }
    try { await this.scope.ledger.commitTerminal(this.effectId, outcome) }
    catch { return { ok: false as const, reason: 'ledger-commit-failed' as const } }
    this.current = 'settled'; this.scope.releaseCapacity(this); return { ok: true as const, state: 'settled' as const }
  }
}
class Ticket implements ConsumedEffectTicket {
  constructor(private readonly permit: Permit) {}
  get effectId() { return this.permit.effectId }
  get state(): 'consumed' | 'settled' { return this.permit.state === 'settled' ? 'settled' : 'consumed' }
  settle(outcome: EffectTerminalOutcome) { return this.permit.settle(outcome) }
}

class Scope {
  readonly openedAt = Date.now()
  private status: 'open' | 'closing' | 'closed' = 'open'
  private usedBytes = 0
  private usedItems = 0
  private sequence = 0
  private permits = new Map<string, Permit>()
  private tasks = new Map<string, { spec: TaskSpec; promise: Promise<unknown> }>()
  private closePromise: Promise<ScopeCloseReport> | null = null
  constructor(readonly id: string, readonly owner: EpochToken, private readonly epochs: EpochRegistry, private readonly spec: OperationScopeSpec, readonly ledger: EffectSettlementLedger, private readonly residuals: InMemoryResidualLedger) {}
  acquireEffectPermit(taskName: string, bytes: number, items = 1): QueueAdmission {
    if (this.status !== 'open') return { kind: 'closed', scopeId: this.id }
    if (!this.epochs.canAdmit(this.owner)) return { kind: 'epoch-invalid', owner: this.owner }
    if (this.usedBytes + bytes > this.spec.queueBudget.bytes) return { kind: 'backpressure', reason: 'byte-limit', retryable: true, blockerTasks: [...this.tasks.keys()] }
    if (this.usedItems + items > this.spec.queueBudget.items) return { kind: 'backpressure', reason: 'item-limit', retryable: true, blockerTasks: [...this.tasks.keys()] }
    const n = ++this.sequence
    const permit = new Permit(`${this.id}:p${n}`, `${this.id}:e${n}`, this, taskName, bytes, items)
    this.usedBytes += bytes; this.usedItems += items; this.permits.set(permit.permitId, permit)
    return { kind: 'admitted', permit }
  }
  ownTask<T>(spec: TaskSpec, run: () => Promise<T>): Promise<T> {
    if (this.status !== 'open' || this.tasks.has(spec.name)) return Promise.reject(new Error('scope-task-not-admitted'))
    const promise = run(); this.tasks.set(spec.name, { spec, promise }); return promise
  }
  close(): Promise<ScopeCloseReport> { if (!this.closePromise) this.closePromise = this.runClose(); return this.closePromise }
  canConsumeReserved() { return this.status !== 'closed' && this.epochs.canCommit(this.owner) }
  releaseCapacity(permit: Permit) { this.usedBytes -= permit.bytes; this.usedItems -= permit.items }
  private async runClose(): Promise<ScopeCloseReport> {
    this.status = 'closing'; this.epochs.seal(this.owner)
    const completed: string[] = []; const timedOut: string[] = []
    for (const phase of PHASE_ORDER) {
      const pending = [...this.tasks.values()].filter((task) => task.spec.phase === phase)
      for (const task of pending) {
        if (task.spec.shutdown.kind === 'must-flush') await task.spec.shutdown.requestFlush()
        const remaining = Math.max(0, Math.min(this.spec.closeDeadlineMs, this.openedAt + this.spec.totalDeadlineMs - Date.now()))
        const result = await Promise.race([task.promise.then(() => true, () => true), new Promise<false>((resolve) => setTimeout(() => resolve(false), remaining))])
        ;(result ? completed : timedOut).push(task.spec.name)
      }
    }
    const released: string[] = []
    for (const permit of this.permits.values()) if (permit.state === 'reserved' && permit.release().ok) released.push(permit.permitId)
    this.status = 'closed'
    const unresolved = [...this.permits.values()].filter((permit) => permit.state === 'consuming').map((permit) => permit.effectId)
    const unsettled = await this.ledger.unsettled(this.id)
    return { outcome: timedOut.length || unresolved.length || unsettled.length ? 'timeout-incomplete' : 'flushed', completedTasks: completed, timedOutTasks: timedOut, unresolvedConsumingEffectIds: unresolved, unsettledConsumedEffectIds: unsettled, releasedPermitIds: released, residual: this.residuals.list(this.id) }
  }
  recordResidual(code: SafeResidualCode, correlationId: string): void {
    this.residuals.record({ effectId: `${this.id}:r${++this.sequence}`, scopeId: this.id, owner: this.owner, code, correlationId, firedAtMs: Date.now(), reconciliationOwner: 'meeting-finalizer' })
  }
}

export function openOperationScope(deps: { epochs: EpochRegistry; residuals: InMemoryResidualLedger; effectSettlements: EffectSettlementLedger }, id: string, owner: EpochToken, spec: OperationScopeSpec) {
  return new Scope(id, owner, deps.epochs, spec, deps.effectSettlements, deps.residuals)
}
