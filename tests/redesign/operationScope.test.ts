import { describe, expect, it, vi } from 'vitest'
import { createEpochRegistry } from '../../src/main/kernel/epoch'
import { InMemoryResidualLedger } from '../../src/main/kernel/residualLedger'
import { openOperationScope, type EffectOpenRecord, type EffectSettlementLedger } from '../../src/main/kernel/scope'

function fixture() {
  const epochs = createEpochRegistry()
  const opened = epochs.openExpected({ kind: 'meeting', resourceId: 'm' }, null)
  if (!opened.ok) throw new Error('open failed')
  const records: EffectOpenRecord[] = []
  const unsettled = new Set<string>()
  const ledger: EffectSettlementLedger = {
    openConsumed: vi.fn(async (record) => { records.push(record); unsettled.add(record.effectId); return { kind: 'completed', result: 'opened' } }),
    commitTerminal: vi.fn(async (id) => { unsettled.delete(id) }),
    unsettled: vi.fn(async () => [...unsettled])
  }
  const scope = openOperationScope({ epochs, residuals: new InMemoryResidualLedger(), effectSettlements: ledger }, 'root', opened.token, {
    totalDeadlineMs: 1000, closeDeadlineMs: 100, queueBudget: { bytes: 10, items: 2 }
  })
  return { epochs, token: opened.token, ledger, records, scope }
}

describe('0.3 P10 finite OperationScope', () => {
  it('one-shot consume CAS lets exactly one caller open the durable effect', async () => {
    const f = fixture()
    const admission = f.scope.acquireEffectPermit('final-stt', 4)
    if (admission.kind !== 'admitted') throw new Error('not admitted')
    const [a, b] = await Promise.all([admission.permit.consume(), admission.permit.consume()])
    expect([a, b].filter((result) => result.ok)).toHaveLength(1)
    expect(f.records).toHaveLength(1)
    const winner = a.ok ? a : b.ok ? b : null
    if (!winner) throw new Error('no winner')
    await expect(winner.ticket.settle({ outcomeId: 'done', kind: 'completed', committedAtMs: 1 })).resolves.toMatchObject({ ok: true })
  })

  it('seal closes new admission but a pre-reserved must-flush permit can settle', async () => {
    const f = fixture()
    let requestFlush!: () => void
    const admission = f.scope.acquireEffectPermit('final-stt', 4)
    if (admission.kind !== 'admitted') throw new Error('not admitted')
    const work = new Promise<void>((resolve) => { requestFlush = async () => {
      const consumed = await admission.permit.consume()
      if (consumed.ok) await consumed.ticket.settle({ outcomeId: 'flushed', kind: 'completed', committedAtMs: 1 })
      resolve()
    } })
    void f.scope.ownTask({ name: 'final-stt', phase: 'data-drain', dependsOn: [], shutdown: { kind: 'must-flush', requestFlush: () => requestFlush() } }, () => work)
    const closing = f.scope.close()
    expect(f.scope.acquireEffectPermit('late', 1)).toMatchObject({ kind: 'closed' })
    await expect(closing).resolves.toMatchObject({ outcome: 'flushed', completedTasks: ['final-stt'] })
  })

  it('concurrent close callers share a report and unused permits are released', async () => {
    const f = fixture()
    const admission = f.scope.acquireEffectPermit('unused', 2)
    if (admission.kind !== 'admitted') throw new Error('not admitted')
    const a = f.scope.close(); const b = f.scope.close()
    expect(a).toBe(b)
    await expect(a).resolves.toMatchObject({ outcome: 'flushed', releasedPermitIds: [admission.permit.permitId] })
  })
})
