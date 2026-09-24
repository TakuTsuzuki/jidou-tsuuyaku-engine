/**
 * 調停ループ(設計 docs/design/BOOST-RECONCILER-2026-09-17.md §5)。
 *
 * - command / 事実 / 効果完了 のどれかが来るたびに: 意図を正規化 → 導出 → 差分があれば publish → あるべき効果を発行。
 * - 効果は種類ごとに 1 つだけ飛行させ、完了は事実へ写してからもう一度調停する。終端を経路ごとに書かない。
 * - 世代 fence は `applyFact` の 1 箇所: 現在の scope.generation と異なる事実・完了は捨てる(R4)。
 */
import {
  meetingScope,
  type BoostEntry,
  type MeetingProcessingState,
  type MeetingScope,
  type SimultaneousRuntime
} from '@shared/processingState'
import { deriveProcessingState, type DeriveOptions } from './derive'
import type {
  BoostEffect,
  BoostEffectKind,
  BoostFacts,
  BoostIntent,
  BoostPorts,
  CloudSessionFact
} from './types'

export interface BoostReconcilerOptions {
  readonly laneReadiness: DeriveOptions['laneReadiness']
  /** 入場判定の再解決に使う上限(port が bounded でない場合の保険) */
  readonly settleTimeoutMs?: number
}

const IDLE_FACTS_DEFAULTS = {
  meeting: 'idle' as const,
  entry: { kind: 'checking' } as BoostEntry,
  entryResolving: false,
  session: { kind: 'absent' } as CloudSessionFact,
  cleanup: 'not_started' as const,
  simultaneous: 'off' as const,
  minutesRetry: 'automatic' as const,
  accountEpoch: 0,
  allowance: { remainingSeconds: null, computedAt: null }
}

export class BoostReconciler {
  private intent: BoostIntent = { kind: 'none' }
  private facts: BoostFacts
  private published: MeetingProcessingState | null = null
  private readonly inflight = new Map<BoostEffectKind, Promise<void>>()
  private sessionEpoch = 0
  private intentSerial = 0
  /** 次の resolve_entry の契機。利用者操作なら対話的な再試行を許す */
  private entryTrigger: 'user' | 'automatic' = 'automatic'
  /** One entry attempt per external signal, never per effect completion (S66-4/U6). */
  private entryRequested = false
  private deferredEntry: BoostEntry | null = null
  private reconciling = false
  private rerun = false
  private readonly settleWaiters = new Set<() => void>()

  constructor(private readonly ports: BoostPorts, private readonly options: BoostReconcilerOptions) {
    this.facts = {
      ...IDLE_FACTS_DEFAULTS,
      scope: meetingScope(0, null),
      lanes: ports.lanes(),
      providerMode: ports.providerMode(),
      speakIdle: ports.speakIdle()
    }
  }

  /**
   * 最初の調停。事実の初期値(entry=checking)を効果(resolve_entry)へ結ぶ。
   * production は事実の供給元を配線してから呼ぶ。資格情報の hydration は窓表示後(S55)。
   */
  start(): void { this.reconcile('start') }

  // ---- 観測 -------------------------------------------------------------
  snapshot(): MeetingProcessingState {
    return this.published ?? this.derive()
  }
  currentIntent(): BoostIntent { return this.intent }
  currentFacts(): BoostFacts { return this.facts }
  /** 飛行中の効果数(テスト・診断用) */
  pending(): number { return this.inflight.size }
  /** 飛行中の効果が無く、導出が安定した時点まで待つ(IPC の応答用)。 */
  settled(timeoutMs = this.options.settleTimeoutMs ?? 30_000): Promise<void> {
    if (this.inflight.size === 0 && !this.reconciling) return Promise.resolve()
    return new Promise((resolve) => {
      const timer = setTimeout(() => { this.settleWaiters.delete(done); resolve() }, timeoutMs)
      timer.unref?.()
      const done = (): void => { clearTimeout(timer); resolve() }
      this.settleWaiters.add(done)
    })
  }

  // ---- command(利用者・会議ライフサイクル) ---------------------------------
  /** Boost を選ぶ。confirmed=false なら entry ready 後に確認待ち(boost_admitting/awaiting_confirmation)で止まる */
  boostPressed(options: { confirmed?: boolean } = {}): string {
    const intentId = `boost-${this.facts.scope.generation}-${++this.intentSerial}`
    this.intent = { kind: 'requested', intentId, confirmed: options.confirmed !== false }
    // 明示要求は入場証拠を fresh に引き直す(利用者操作なので Keychain 再試行などを許す)
    this.entryTrigger = 'user'
    this.facts = { ...this.facts, entry: { kind: 'checking' } }
    // 利用者の再要求は議事録 lane の再試行予算も戻す(次の会議・次の試行を automatic から始める)
    this.facts = { ...this.facts, minutesRetry: 'automatic' }
    // AP-97: 縮退(session failed)からの再要求は利用者の回復操作。古い attempt は epoch で捨て、session を引き直す
    if (this.facts.session.kind === 'failed') {
      this.sessionEpoch += 1
      this.facts = { ...this.facts, session: { kind: 'absent' } }
    }
    this.reconcile('boostPressed')
    return intentId
  }
  boostConfirmed(): void {
    if (this.intent.kind !== 'requested') { this.reconcile('boostConfirmed(noop)'); return }
    this.intent = { ...this.intent, confirmed: true }
    this.reconcile('boostConfirmed')
  }
  /** 端末内へ戻す(明示 OFF)。離脱中の再押下は後始末の再試行 */
  localPressed(): void {
    if (this.intent.kind === 'none') { this.reconcile('localPressed(noop)'); return }
    if (this.intent.kind === 'revoked') {
      if (this.facts.cleanup === 'retry_required') this.facts = { ...this.facts, cleanup: 'not_started' }
      this.reconcile('localPressed(retry)')
      return
    }
    this.intent = { kind: 'revoked', intentId: this.intentIdOrNull(), cause: 'user' }
    this.facts = { ...this.facts, cleanup: 'not_started' }
    this.reconcile('localPressed')
  }
  /** 入場証拠の再確認(BOOST_ENTRY_CHECK は user、起動時・停止後は automatic)。意図は変えない */
  refreshEntry(trigger: 'user' | 'automatic' = 'user'): void {
    if (trigger === 'user') this.entryTrigger = 'user'
    this.facts = { ...this.facts, entry: { kind: 'checking' } }
    this.reconcile('refreshEntry')
  }
  /** Commercial の quota snapshot から残量表示を更新する(表示だけ。認可には使わない) */
  setAllowance(allowance: BoostFacts['allowance']): void {
    this.applyFact({ allowance }, 'allowance')
  }
  meetingStarted(scope: MeetingScope): void {
    this.facts = { ...this.facts, scope, meeting: 'active', session: { kind: 'absent' } }
    // root §8 MEETING_STARTED: idle proof は認可に使わず fresh に再確認する
    if (this.intent.kind === 'admitted') this.facts = { ...this.facts, entry: { kind: 'checking' } }
    this.reconcile('meetingStarted')
  }
  /** 会議停止。意図を meeting_ended で失効させ、後始末の完了(または retry_required)まで待つ */
  async meetingEnded(nextScope: MeetingScope): Promise<void> {
    if (this.intent.kind !== 'none') {
      this.intent = { kind: 'revoked', intentId: this.intentIdOrNull(), cause: 'meeting_ended' }
    }
    this.facts = { ...this.facts, meeting: 'ending', cleanup: this.intent.kind === 'none' ? 'done' : 'not_started' }
    this.reconcile('meetingEnded')
    await this.settled()
    // 後始末が終わっていれば新しい会議 scope の idle へ。失敗(retry_required)なら leaving を保つ
    if (this.facts.cleanup !== 'retry_required') {
      this.facts = { ...this.facts, scope: nextScope, meeting: 'idle', session: { kind: 'absent' }, entry: { kind: 'checking' } }
      this.reconcile('meetingEnded(idle)')
    }
  }
  /** Commercial: account authority の喪失。意図を失効させ、account cleanup を後始末に含める */
  authorityLost(accountEpoch: number): void {
    this.facts = { ...this.facts, accountEpoch }
    if (this.intent.kind === 'none') { this.reconcile('authorityLost'); return }
    this.intent = { kind: 'revoked', intentId: this.intentIdOrNull(), cause: 'authority_lost' }
    this.facts = { ...this.facts, cleanup: 'not_started' }
    this.reconcile('authorityLost')
  }
  /** account cleanup 完了(account_invalidated)は leaving を完了させる */
  accountCleanupCompleted(): void {
    if (this.intent.kind === 'revoked' && this.intent.cause === 'authority_lost') {
      this.facts = { ...this.facts, cleanup: 'done' }
    }
    this.reconcile('accountCleanupCompleted')
  }

  // ---- 事実(port からの push) -------------------------------------------
  /**
   * 事実の更新は常に受ける。遅れて届いた効果の完了は導出が事実から毎回計算するので状態を誤らせない
   * (R4: 変異選別で世代 fence は検出不能=冗長と判明し削除。session は epoch で識別する)。
   */
  applyFact(patch: Partial<Omit<BoostFacts, 'scope'>>, cause = 'fact'): void {
    this.updateFacts(patch, cause, true)
  }
  private updateFacts(patch: Partial<Omit<BoostFacts, 'scope'>>, cause: string, requestEntry = false): void {
    this.facts = { ...this.facts, ...patch }
    this.reconcile(cause, requestEntry)
  }
  reportEntry(entry: BoostEntry): void { this.applyFact({ entry, entryResolving: false }, 'entry') }
  reportSession(session: CloudSessionFact): void {
    if (session.kind !== 'absent' && session.epoch !== this.sessionEpoch) return // 古い attempt
    this.applyFact({ session }, 'session')
  }
  reportSimultaneous(simultaneous: Exclude<SimultaneousRuntime, 'hidden'>): void {
    this.applyFact({ simultaneous }, 'simultaneous')
  }
  /** lane / providerMode / speakIdle は pull。変化した側がこれを呼んで再調停させる */
  kick(cause = 'kick'): void { this.reconcile(cause) }

  // ---- 内部 -------------------------------------------------------------
  private intentIdOrNull(): string | null {
    return this.intent.kind === 'none' ? null : this.intent.intentId
  }

  private pull(): void {
    this.facts = {
      ...this.facts,
      lanes: this.ports.lanes(),
      providerMode: this.ports.providerMode(),
      speakIdle: this.ports.speakIdle()
    }
  }

  /** 意図の正規化: 事実が意図の前提を変えたときの唯一の書換え場所 */
  private normalizeIntent(): void {
    const intent = this.intent
    const facts = this.facts
    if (intent.kind === 'requested') {
      if (facts.entry.kind === 'ready') {
        if (intent.confirmed) {
          this.intent = { kind: 'admitted', intentId: intent.intentId, proof: { revision: facts.entry.proofRevision, checkedAt: facts.entry.checkedAt } }
        }
        return
      }
      if (facts.entry.kind !== 'checking') this.intent = { kind: 'none' } // 入場拒否: 理由は local.entry が持つ
      return
    }
    if (intent.kind === 'admitted') {
      if (facts.entry.kind === 'action_required' && facts.entry.action === 'login') {
        this.intent = { kind: 'revoked', intentId: intent.intentId, cause: 'authority_lost' }
        this.facts = { ...facts, cleanup: 'not_started' }
      }
      return
    }
    if (intent.kind === 'revoked' && facts.cleanup === 'done') {
      this.intent = { kind: 'none' }
      this.facts = {
        ...facts,
        cleanup: 'not_started',
        session: { kind: 'absent' },
        meeting: facts.meeting === 'ending' ? 'idle' : facts.meeting,
        entry: { kind: 'checking' } // 離脱後の入場証拠は引き直す(AP-93)
      }
      // 引き直しは離脱(外部の合図)の帰結として1回だけ要求する。効果の完了で走る調停は判定を要求しないため、
      // ここで要求しないと local/checking のまま判定が飛ばず止まる(explore:boost O1、2026-09-24 監査)
      this.entryRequested = true
      this.sessionEpoch += 1
    }
  }

  private derive(): MeetingProcessingState {
    return deriveProcessingState(this.intent, this.facts, { laneReadiness: this.options.laneReadiness })
  }

  private reconcile(cause: string, requestEntry = true): void {
    if (requestEntry) this.entryRequested = true
    if (this.reconciling) { this.rerun = true; return }
    this.reconciling = true
    try {
      do {
        this.rerun = false
        if (this.entryRequested && this.facts.entry === this.deferredEntry) {
          this.facts = { ...this.facts, entry: { kind: 'checking' } }
          this.deferredEntry = null
        }
        this.pull()
        this.normalizeIntent()
        const before = this.published?.kind ?? 'local'
        const next = this.derive()
        if (!sameState(this.published, next)) {
          this.published = next
          this.ports.publish(next)
        }
        const effects = this.desiredEffects(next)
        this.ports.journal?.({
          at: this.ports.now?.() ?? new Date().toISOString(), cause, before, after: next.kind,
          intent: this.intent.kind, effects: effects.map((effect) => effect.kind)
        })
        for (const effect of effects) this.launch(effect)
      } while (this.rerun)
    } finally {
      this.reconciling = false
    }
    if (this.inflight.size === 0) this.wakeSettleWaiters()
  }

  /** あるべき事実と実際の差分 → 効果(設計 §5 の表)。飛行中の種類は再発行しない */
  private desiredEffects(state: MeetingProcessingState): BoostEffect[] {
    const facts = this.facts
    const effects: BoostEffect[] = []
    const want = (effect: BoostEffect): void => {
      if (effect.kind === 'resolve_entry' && !this.entryRequested) return
      if (!this.inflight.has(effect.kind)) effects.push(effect)
    }
    const wantLocalProvider = (): void => {
      if (facts.providerMode !== 'local' && facts.speakIdle) want({ kind: 'apply_provider', mode: 'local' })
    }
    switch (state.kind) {
      case 'local':
        wantLocalProvider()
        if (facts.entry.kind === 'checking' && !facts.entryResolving) want({ kind: 'resolve_entry', trigger: this.entryTrigger })
        break
      case 'boost_admitting':
        if (facts.entry.kind === 'checking' && !facts.entryResolving) want({ kind: 'resolve_entry', trigger: this.entryTrigger })
        break
      case 'boost_ready':
        wantLocalProvider()
        if (facts.entry.kind === 'checking' && !facts.entryResolving) want({ kind: 'resolve_entry', trigger: this.entryTrigger })
        break
      case 'boost_starting':
        if (facts.entry.kind === 'checking' && !facts.entryResolving) { want({ kind: 'resolve_entry', trigger: this.entryTrigger }); break }
        if (facts.providerMode !== 'cloud') { if (facts.speakIdle) want({ kind: 'apply_provider', mode: 'cloud' }); break }
        if (facts.session.kind === 'absent') want({ kind: 'start_session', epoch: this.sessionEpoch })
        break
      case 'boost_active':
        break
      case 'boost_degraded':
        if (state.meeting === 'idle' && facts.entry.kind === 'checking' && !facts.entryResolving) want({ kind: 'resolve_entry', trigger: this.entryTrigger })
        // 縮退中は provider を端末内へ。再入場(session ready)は port の再試行が事実として届く
        if (facts.session.kind === 'failed') wantLocalProvider()
        break
      case 'boost_leaving':
        if (facts.cleanup === 'not_started') want({ kind: 'run_cleanup', cause: state.cause })
        break
    }
    return effects
  }

  private launch(effect: BoostEffect): void {
    // in-flight の事実は port を呼ぶ**前**に記録する。port は同期的に(await 前に)事実を読み返してよい
    // (AP-97: Personal の session 監視は start_session の直後に `session=starting` を前提に評価する)
    if (effect.kind === 'resolve_entry') {
      this.entryRequested = false
      this.facts = { ...this.facts, entryResolving: true }
    }
    if (effect.kind === 'run_cleanup') this.facts = { ...this.facts, cleanup: 'running' }
    if (effect.kind === 'start_session') this.facts = { ...this.facts, session: { kind: 'starting', epoch: effect.epoch } }
    const run = this.execute(effect)
      .catch(() => undefined)
      .finally(() => {
        if (this.inflight.get(effect.kind) === run) this.inflight.delete(effect.kind)
        this.reconcile(`${effect.kind}:done`, false)
      })
    this.inflight.set(effect.kind, run)
  }

  private async execute(effect: BoostEffect): Promise<void> {
    switch (effect.kind) {
      case 'resolve_entry': {
        this.entryTrigger = 'automatic' // 契機は一度だけ消費する
        let entry: BoostEntry
        try { entry = await this.ports.resolveEntry(effect.trigger) } catch { entry = { kind: 'unavailable', reason: 'verification_failed', retry: 'manual' } }
        if (entry.kind === 'checking') {
          // A non-terminal port result must neither spin nor leave the UI permanently busy.
          entry = { kind: 'unavailable', reason: 'verification_failed', retry: 'bounded' }
          this.deferredEntry = entry
        }
        this.updateFacts({ entry, entryResolving: false }, 'resolve_entry')
        return
      }
      case 'apply_provider': {
        const mode = await this.ports.applyProvider(effect.mode).catch(() => this.ports.providerMode())
        this.updateFacts({ providerMode: mode }, `apply_provider(${effect.mode})`)
        return
      }
      case 'start_session': {
        let session: CloudSessionFact
        try { session = await this.ports.startSession(effect.epoch) } catch { session = { kind: 'failed', epoch: effect.epoch, reason: 'connection_failed', retry: 'none' } }
        if (session.kind === 'starting') return // ready/failed は reportSession で届く
        if (effect.epoch !== this.sessionEpoch) return
        this.updateFacts({ session }, 'start_session')
        return
      }
      case 'stop_session':
        await this.ports.stopSession()
        this.updateFacts({ session: { kind: 'absent' } }, 'stop_session')
        return
      case 'run_cleanup': {
        try {
          await this.ports.runCleanup(effect.cause)
          this.updateFacts({ cleanup: 'done', session: { kind: 'absent' } }, 'run_cleanup')
        } catch {
          this.updateFacts({ cleanup: 'retry_required' }, 'run_cleanup(failed)')
        }
        return
      }
    }
  }

  private wakeSettleWaiters(): void {
    const waiters = [...this.settleWaiters]
    this.settleWaiters.clear()
    for (const wake of waiters) wake()
  }
}

/** 公開する snapshot の同値判定(構造比較。参照が変わっても内容が同じなら publish しない) */
function sameState(a: MeetingProcessingState | null, b: MeetingProcessingState): boolean {
  if (!a) return false
  return JSON.stringify(a) === JSON.stringify(b)
}

export { deriveProcessingState } from './derive'
export type { BoostFacts, BoostIntent, BoostEffect, BoostPorts, CloudSessionFact, CleanupFact, BoostLeaveCause } from './types'
export type { LaneReadiness } from './derive'
