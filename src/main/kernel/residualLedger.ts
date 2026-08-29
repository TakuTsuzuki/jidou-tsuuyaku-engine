import type { EpochToken } from './epoch'

export type SafeResidualCode = 'request-fired-no-cancel-ack' | 'helper-kill-unconfirmed' | 'late-temp-artifact' | 'file-close-unconfirmed'
export type ResidualEffect = Readonly<{
  effectId: string
  scopeId: string
  owner: EpochToken
  code: SafeResidualCode
  correlationId: string
  firedAtMs: number
  reconciliationOwner: 'meeting-finalizer' | 'artifact-closer' | 'ops-review'
}>

export class InMemoryResidualLedger {
  private readonly effects = new Map<string, ResidualEffect>()
  record(effect: ResidualEffect): void { if (!this.effects.has(effect.effectId)) this.effects.set(effect.effectId, effect) }
  list(scopeId: string): readonly ResidualEffect[] { return [...this.effects.values()].filter((effect) => effect.scopeId === scopeId) }
  markResolved(effectId: string): void { this.effects.delete(effectId) }
}
