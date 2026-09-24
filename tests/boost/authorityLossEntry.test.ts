/**
 * 監査 2026-09-24(`npm run explore:boost` 深さ6の O1 busy-terminal を固定): 認可喪失で離脱が完了した後、
 * 入場状態を引き直す(AP-93)ときに入場判定を要求し忘れ、Boost が「確認中」のまま止まった。
 * 経路: 待機中に Boost 選択(確認済み)→ 入場 ready → 入場判定が login を返す → 離脱 → cleanup 完了 → local/checking で停止。
 */
import { describe, expect, it } from 'vitest'
import { IDLE_LOCAL_LANES, type BoostEntry, type CoreLaneSnapshot, type MeetingProcessingState } from '@shared/processingState'
import { BoostReconciler } from '../../src/main/boost/reconciler'
import type { BoostLeaveCause, BoostPorts, CloudSessionFact } from '../../src/main/boost/types'

const READY: BoostEntry = { kind: 'ready', proofRevision: 'p', checkedAt: '2026-09-24T00:00:00.000Z' }
const LOGIN: BoostEntry = { kind: 'action_required', action: 'login' }
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

class Ports implements BoostPorts {
  entry: BoostEntry = READY
  published: MeetingProcessingState[] = []
  resolveCount = 0
  async resolveEntry(): Promise<BoostEntry> { this.resolveCount += 1; await tick(); return this.entry }
  async applyProvider(mode: 'local' | 'cloud'): Promise<'local' | 'cloud'> { await tick(); return mode }
  async startSession(epoch: number): Promise<CloudSessionFact> { await tick(); return { kind: 'failed', epoch, reason: 'provider_unavailable', retry: 'none' } }
  async stopSession(): Promise<void> { await tick() }
  async runCleanup(_cause: BoostLeaveCause): Promise<void> { await tick() }
  lanes(): CoreLaneSnapshot { return IDLE_LOCAL_LANES }
  providerMode(): 'local' | 'cloud' { return 'local' }
  speakIdle(): boolean { return true }
  publish(state: MeetingProcessingState): void { this.published.push(state) }
}

async function settle(reconciler: BoostReconciler): Promise<void> {
  for (let i = 0; i < 30; i += 1) {
    await reconciler.settled(200)
    await tick()
    if (reconciler.pending() === 0) { await tick(); if (reconciler.pending() === 0) return }
  }
}

describe('O1/AP-93: 認可喪失で離脱した後、入場状態は「確認中」で止まらず判定し直す', () => {
  it('待機中の Boost 選択が login 要求で離脱したら、local の入場はログイン導線(action_required)に落ち着く', async () => {
    const ports = new Ports()
    const reconciler = new BoostReconciler(ports, { laneReadiness: () => ({ stt: false, minutes: false }), settleTimeoutMs: 500 })
    reconciler.start()
    await settle(reconciler)
    reconciler.boostPressed({ confirmed: true })
    await settle(reconciler)
    expect(ports.published.at(-1)?.kind).toBe('boost_ready')

    ports.entry = LOGIN
    reconciler.refreshEntry('automatic')
    await settle(reconciler)

    const last = ports.published.at(-1)
    expect(last?.kind).toBe('local')
    expect(last && 'entry' in last ? last.entry : null).toEqual(LOGIN)
    expect(reconciler.pending()).toBe(0)
  })
})
