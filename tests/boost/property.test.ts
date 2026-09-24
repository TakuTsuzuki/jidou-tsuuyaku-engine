/**
 * R1 / R2 / R3 / R4 / R11 / R12: 任意の command・事実列で不変条件が成立する(property test)。
 * fake port は Personal 型(session=provider 確立で即 ready)と Commercial 型(session は非同期に ready/failed が届く)。
 * 設計: docs/design/BOOST-RECONCILER-2026-09-17.md §7, §9
 */
import { describe, expect, it } from 'vitest'
import { boostCoreLanesReady } from '@shared/boostSttPolicy'
import { IDLE_LOCAL_LANES, meetingScope, processingPresentation, type BoostEntry, type CoreLaneSnapshot, type MeetingProcessingState } from '@shared/processingState'
import { BoostReconciler } from '../../src/main/boost/reconciler'
import type { BoostJournalEntry, BoostLeaveCause, BoostPorts, CloudSessionFact } from '../../src/main/boost/types'

const READY: BoostEntry = { kind: 'ready', proofRevision: 'p', checkedAt: '2026-09-17T00:00:00.000Z' }
// 監査 2026-09-24(A1): 本番の Boost は認識・字幕翻訳が端末内のまま、議事録だけ cloud(S62-1/S69-2)。
// 旧 fixture は「STT も cloud なら ready」という本番と逆の判定を注入していた。判定は本番と同じ関数で行う
const CLOUD: CoreLaneSnapshot = { remoteStt: 'local', myStt: 'local', translation: 'local', minutes: 'cloud' }
const LOCAL_ACTIVE: CoreLaneSnapshot = { remoteStt: 'local', myStt: 'local', translation: 'local', minutes: 'local' }
const PAIR = { meetingLanguage: 'en', myLanguage: 'ja' }
const laneReadiness = (lanes: CoreLaneSnapshot) => ({ stt: boostCoreLanesReady(lanes, PAIR), minutes: lanes.minutes === 'cloud' })
const coreLanesReady = (lanes: CoreLaneSnapshot) => laneReadiness(lanes).stt && laneReadiness(lanes).minutes

/** 決定的な乱数(再現性) */
function rng(seed: number): () => number {
  let s = seed >>> 0
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 0x1_0000_0000 }
}

type Edition = 'personal' | 'commercial'

class FakePorts implements BoostPorts {
  entry: BoostEntry = READY
  mode: 'local' | 'cloud' = 'local'
  meetingActive = false
  idle = true
  cleanupFailNext = false
  applyDelayed = false
  published: MeetingProcessingState[] = []
  journalEntries: BoostJournalEntry[] = []
  cloudEffectsWhileIntent: string[] = []
  pendingSessionEpoch: number | null = null
  private readonly delayed: Array<() => void> = []
  constructor(readonly edition: Edition, readonly reconcilerRef: { current: BoostReconciler | null }) {}

  resolveTriggers: Array<'user' | 'automatic'> = []
  async resolveEntry(trigger: 'user' | 'automatic'): Promise<BoostEntry> { this.resolveTriggers.push(trigger); await tick(); return this.entry }
  async applyProvider(mode: 'local' | 'cloud'): Promise<'local' | 'cloud'> {
    this.cloudEffectsWhileIntent.push(`apply_${mode}:${this.reconcilerRef.current?.currentIntent().kind}`)
    if (this.applyDelayed) await new Promise<void>((resolve) => this.delayed.push(resolve))
    else await tick()
    this.mode = mode
    return mode
  }
  async startSession(epoch: number): Promise<CloudSessionFact> {
    this.cloudEffectsWhileIntent.push(`session:${this.reconcilerRef.current?.currentIntent().kind}`)
    await tick()
    if (this.edition === 'personal') {
      return this.mode === 'cloud' && this.meetingActive ? { kind: 'ready', epoch } : { kind: 'failed', epoch, reason: 'provider_unavailable', retry: 'none' }
    }
    this.pendingSessionEpoch = epoch
    return { kind: 'starting', epoch }
  }
  async stopSession(): Promise<void> { await tick(); this.pendingSessionEpoch = null }
  async runCleanup(_cause: BoostLeaveCause): Promise<void> {
    await tick()
    if (this.cleanupFailNext) { this.cleanupFailNext = false; throw new Error('cleanup failed') }
    this.mode = 'local'
    this.pendingSessionEpoch = null
  }
  lanes(): CoreLaneSnapshot { return !this.meetingActive ? IDLE_LOCAL_LANES : this.mode === 'cloud' ? CLOUD : LOCAL_ACTIVE }
  providerMode(): 'local' | 'cloud' { return this.mode }
  speakIdle(): boolean { return this.idle }
  publish(state: MeetingProcessingState): void { this.published.push(state) }
  journal(entry: BoostJournalEntry): void { this.journalEntries.push(entry) }
  /** 遅延させた provider 切替を完了させる(世代 fence の検査用) */
  releaseDelayed(): void { for (const resolve of this.delayed.splice(0)) resolve() }
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
async function settle(reconciler: BoostReconciler): Promise<void> {
  for (let i = 0; i < 30; i += 1) {
    await reconciler.settled(200)
    await tick()
    if (reconciler.pending() === 0) { await tick(); if (reconciler.pending() === 0) return }
  }
}

type Step =
  | 'boostPressed' | 'localPressed' | 'refreshEntry' | 'meetingStarted' | 'meetingEnded'
  | 'entryReady' | 'entryOffline' | 'entryNoKey' | 'entryNeedsFunding'
  | 'sessionReady' | 'sessionDropAuto' | 'sessionDropTerminal'
  | 'speakBusy' | 'speakIdle' | 'cleanupFailNext' | 'authorityLost'

const STEPS: Step[] = ['boostPressed', 'boostPressed', 'localPressed', 'refreshEntry', 'meetingStarted', 'meetingEnded',
  'entryReady', 'entryOffline', 'entryNoKey', 'entryNeedsFunding', 'sessionReady', 'sessionDropAuto', 'sessionDropTerminal',
  'speakBusy', 'speakIdle', 'cleanupFailNext', 'authorityLost']

function build(edition: Edition) {
  const ref: { current: BoostReconciler | null } = { current: null }
  const ports = new FakePorts(edition, ref)
  const reconciler = new BoostReconciler(ports, { laneReadiness, settleTimeoutMs: 500 })
  ref.current = reconciler
  reconciler.start()
  return { ports, reconciler }
}

let generation = 0
async function apply(step: Step, ports: FakePorts, reconciler: BoostReconciler): Promise<void> {
  switch (step) {
    case 'boostPressed': reconciler.boostPressed(); break
    case 'localPressed': reconciler.localPressed(); break
    case 'refreshEntry': reconciler.refreshEntry(); break
    case 'meetingStarted':
      if (ports.meetingActive) break
      ports.meetingActive = true
      reconciler.meetingStarted(meetingScope(generation, `m-${generation}`))
      break
    case 'meetingEnded':
      if (!ports.meetingActive) break
      ports.meetingActive = false
      generation += 1
      await reconciler.meetingEnded(meetingScope(generation, null))
      break
    case 'entryReady': ports.entry = READY; reconciler.reportEntry(READY); break
    case 'entryOffline': ports.entry = { kind: 'unavailable', reason: 'offline', retry: 'bounded' }; reconciler.reportEntry(ports.entry); break
    case 'entryNoKey': ports.entry = { kind: 'action_required', action: 'configure_provider' }; reconciler.reportEntry(ports.entry); break
    case 'entryNeedsFunding': ports.entry = { kind: 'action_required', action: 'add_time', secondaryAction: 'view_plans' }; reconciler.reportEntry(ports.entry); break
    case 'sessionReady':
      if (ports.pendingSessionEpoch !== null) reconciler.reportSession({ kind: 'ready', epoch: ports.pendingSessionEpoch })
      break
    case 'sessionDropAuto':
      if (ports.pendingSessionEpoch !== null) reconciler.reportSession({ kind: 'failed', epoch: ports.pendingSessionEpoch, reason: 'connection_failed', retry: 'automatic' })
      break
    case 'sessionDropTerminal':
      if (ports.pendingSessionEpoch !== null) reconciler.reportSession({ kind: 'failed', epoch: ports.pendingSessionEpoch, reason: 'quota_exhausted', retry: 'none' })
      break
    case 'speakBusy': ports.idle = false; reconciler.kick('speakBusy'); break
    case 'speakIdle': ports.idle = true; reconciler.kick('speakIdle'); break
    case 'cleanupFailNext': ports.cleanupFailNext = true; break
    case 'authorityLost': if (ports.edition === 'commercial') reconciler.authorityLost(Date.now()); break
  }
}

function checkInvariants(label: string, ports: FakePorts, reconciler: BoostReconciler): void {
  const state = reconciler.snapshot()
  const presentation = processingPresentation(state)
  const facts = reconciler.currentFacts()
  // I1(R1): 効果が全部完了した後に busy が残るのは「port が所有する外部依存を 1 つ待っている」ときだけ:
  //  (a) 利用者の確認待ち (b) 逐次通訳の idle 境界待ち(S20-1) (c) relay の非同期 ready/failed 待ち。
  //  それ以外の busy は「終端を誰も持たない」= AP-93/94 の型なので違反。
  const justified =
    (state.kind === 'boost_admitting' && state.stage === 'awaiting_confirmation') ||
    (state.kind === 'boost_starting' && (!facts.speakIdle || facts.session.kind === 'starting'))
  if (!justified) expect(presentation.boostBusy, `${label}: busy が残った ${JSON.stringify(state)}`).toBe(false)
  // 依存が解けた後は必ず動く: idle かつ session が非 starting なら starting に留まらない
  if (state.kind === 'boost_starting' && facts.speakIdle && facts.session.kind !== 'starting') {
    expect.fail(`${label}: 依存が無いのに boost_starting に留まった ${JSON.stringify(facts)}`)
  }
  // I2(R2): 表示と実 provider の一致
  if (state.kind === 'boost_active') expect(ports.mode, `${label}: active なのに provider=${ports.mode}`).toBe('cloud')
  if (state.kind === 'local' && facts.speakIdle) expect(ports.mode, `${label}: local なのに provider=${ports.mode}`).toBe('local')
  if (state.kind === 'boost_ready') expect(ports.mode, `${label}: ready(idle) なのに provider=${ports.mode}`).toBe('local')
  // I3(R3): cloud の効果は admitted の意図があるときだけ
  for (const record of ports.cloudEffectsWhileIntent) {
    if (record.startsWith('apply_cloud:') || record.startsWith('session:')) expect(record.endsWith(':admitted'), `${label}: ${record}`).toBe(true)
  }
  // R11: 導出で同時通訳 on を作らない
  if ('simultaneous' in state && state.simultaneous === 'on') expect(facts.simultaneous).toBe('on')
  // 意図と状態の対応(§9)
  const intent = reconciler.currentIntent()
  if (intent.kind === 'none') expect(state.kind).toBe('local')
  if (state.kind === 'boost_active' || state.kind === 'boost_starting' || state.kind === 'boost_ready' || state.kind === 'boost_degraded') expect(intent.kind).toBe('admitted')
}

describe('BoostReconciler property(R1〜R4, R11, R12)', () => {
  it.each<Edition>(['personal', 'commercial'])('%s: 乱数 250 列 × 12 手で不変条件が成立する', async (edition) => {
    const random = rng(edition === 'personal' ? 20260917 : 20260918)
    for (let run = 0; run < 250; run += 1) {
      generation = 1
      const { ports, reconciler } = build(edition)
      await settle(reconciler)
      const steps: Step[] = []
      for (let i = 0; i < 12; i += 1) {
        const step = STEPS[Math.floor(random() * STEPS.length)]!
        steps.push(step)
        await apply(step, ports, reconciler)
        await settle(reconciler)
        // Commercial: session=starting のまま止まるのは port の非同期待ちなので、待たずに次へ進む(I1 は starting を busy にしない)
        checkInvariants(`${edition} run=${run} steps=${steps.join('>')}`, ports, reconciler)
      }
      // 終端: 明示 OFF と会議終了で必ず local へ収束する(R5/R8)
      ports.idle = true
      reconciler.localPressed(); await settle(reconciler)
      if (reconciler.currentFacts().cleanup === 'retry_required') { reconciler.localPressed(); await settle(reconciler) }
      if (ports.meetingActive) { ports.meetingActive = false; generation += 1; await reconciler.meetingEnded(meetingScope(generation, null)); await settle(reconciler) }
      expect(reconciler.snapshot().kind, `${edition} run=${run} steps=${steps.join('>')}`).toBe('local')
      expect(processingPresentation(reconciler.snapshot()).boostBusy).toBe(false)
    }
  }, 120_000)

  it('R4: 会議終了を跨いだ遅延完了は新しい世代の状態を動かさない', async () => {
    const { ports, reconciler } = build('personal')
    await settle(reconciler)
    ports.meetingActive = true
    reconciler.meetingStarted(meetingScope(1, 'm-1'))
    ports.applyDelayed = true
    reconciler.boostPressed()
    await tick(); await tick()
    expect(reconciler.snapshot().kind).toBe('boost_starting')
    // provider 切替が飛行中のまま会議が終わる
    ports.meetingActive = false
    ports.applyDelayed = false
    const ended = reconciler.meetingEnded(meetingScope(2, null))
    await tick()
    ports.releaseDelayed() // 旧世代の apply_provider(cloud) が今完了する
    await ended
    await settle(reconciler)
    expect(reconciler.snapshot()).toMatchObject({ kind: 'local', scope: { generation: 2 } })
    expect(ports.mode).toBe('local')
  })

  it('R8: 後始末失敗 → retry_required → 再押下で local', async () => {
    const { ports, reconciler } = build('personal')
    await settle(reconciler)
    ports.meetingActive = true
    reconciler.meetingStarted(meetingScope(1, 'm-1'))
    reconciler.boostPressed(); await settle(reconciler)
    expect(reconciler.snapshot().kind).toBe('boost_active')
    ports.cleanupFailNext = true
    ports.meetingActive = false
    await reconciler.meetingEnded(meetingScope(2, null))
    await settle(reconciler)
    expect(reconciler.snapshot()).toMatchObject({ kind: 'boost_leaving', cleanup: 'retry_required', cause: 'meeting_ended' })
    reconciler.localPressed(); await settle(reconciler)
    expect(reconciler.snapshot().kind).toBe('local')
    expect(processingPresentation(reconciler.snapshot()).boostBusy).toBe(false)
  })
})
