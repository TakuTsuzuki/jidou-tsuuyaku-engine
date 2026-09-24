/**
 * Boost 状態機械の網羅探索器(機械部分 A)。owner 指示 2026-09-17:
 * 「全ての判断機会・アクションに対して起こりうる分岐を全部機械的に追う」。
 *
 * 実物の BoostReconciler を、効果の完了を**保留できる** port で駆動し、各状態から
 *   ① 利用者・会議の command 全種
 *   ② 外部から届く事実 全種(入場証拠・session・同時通訳・lane・speak 境界・provider のずれ)
 *   ③ 飛行中の効果の完了 全結果(catalog の全 outcome + 例外)
 * を全部枝分かれさせ、到達状態を重複除去しながら BFS で辿る(明示状態モデル検査)。
 *
 * 各状態で機械検査する不変条件(設計 R1〜R4, R11, R12 + 出口):
 *   O1 busy-terminal : 飛行中の効果が無いのに busy な状態。正当化条件(利用者確認待ち・speak 境界待ち・
 *                      port が所有する非同期 session 待ち)以外は違反。正当化されたものは「誰がその事実を届けるか」の
 *                      質問として AI 読解へ回す(questions.md)
 *   O2 表示=実 provider(active ⇒ cloud、local(idle 境界) ⇒ local)
 *   O3 cloud 効果は intent=admitted のときだけ
 *   O4 recovery=none は account_blocked だけ
 *   O5 出口: 全状態から「command + 効果完了」だけで local に戻れる(外部の事実を待たずに)
 *   O6 意図と状態の対応
 *
 * CLI: scripts/boost-explore.ts。回帰: tests/boost/explore.test.ts(depth 4 で違反 0)。
 */
import {
  IDLE_LOCAL_LANES,
  meetingScope,
  processingPresentation,
  type BoostEntry,
  type CoreLaneSnapshot,
  type MeetingProcessingState,
  type SimultaneousRuntime
} from '../../src/shared/processingState'
import { BoostReconciler } from '../../src/main/boost/reconciler'
import type { BoostEffect, BoostLeaveCause, BoostPorts, CloudSessionFact } from '../../src/main/boost/types'

// ---- catalog(列挙する分岐の正本。実 port の書き手と照合するのは boost-port-catalog.ts) ----------------

const READY: BoostEntry = { kind: 'ready', proofRevision: 'p', checkedAt: '2026-09-17T00:00:00.000Z' }
export const ENTRY_CATALOG: Record<string, BoostEntry> = {
  ready: READY,
  checking: { kind: 'checking' },
  'action:login': { kind: 'action_required', action: 'login' },
  'action:accept_consent': { kind: 'action_required', action: 'accept_consent' },
  'action:contact_support': { kind: 'action_required', action: 'contact_support' },
  'action:configure_provider': { kind: 'action_required', action: 'configure_provider' },
  'action:configure_provider:rejected': { kind: 'action_required', action: 'configure_provider', cause: 'credential_rejected' },
  'action:add_time': { kind: 'action_required', action: 'add_time', secondaryAction: 'view_plans' } as BoostEntry,
  'unavailable:offline:bounded': { kind: 'unavailable', reason: 'offline', retry: 'bounded' },
  'unavailable:service:bounded': { kind: 'unavailable', reason: 'service_unavailable', retry: 'bounded' },
  'unavailable:verification:manual': { kind: 'unavailable', reason: 'verification_failed', retry: 'manual' },
  'unavailable:credential_locked:manual': { kind: 'unavailable', reason: 'credential_locked', retry: 'manual' }
  // 旧 'unavailable:provider_unreachable' は BoostEntry に存在しない入場(provider_unreachable は service_unavailable
  // から導く BoostEntryBlockedReason)。型検査の拡大(2026-09-24)で判明し、到達不能な入場の探索を外した
}
export const REASONS = [
  'connection_failed', 'service_unavailable', 'quota_exhausted', 'consent_required', 'account_blocked',
  'provider_unavailable', 'minutes_unavailable', 'stt_forced_local', 'cost_ceiling', 'reserve_failed'
] as const
const RETRIES = ['automatic', 'none'] as const
/** derive が区別する等価クラス: off / on(=starting) / それ以外(stopping=recovery_required) */
export const SIMUL: Array<Exclude<SimultaneousRuntime, 'hidden'>> = ['off', 'on', 'recovery_required']
const CLOUD: CoreLaneSnapshot = { remoteStt: 'cloud', myStt: 'cloud', translation: 'local', minutes: 'cloud' }
const LOCAL_ACTIVE: CoreLaneSnapshot = { remoteStt: 'local', myStt: 'local', translation: 'local', minutes: 'local' }
const MINUTES_ONLY_LOCAL: CoreLaneSnapshot = { remoteStt: 'cloud', myStt: 'cloud', translation: 'local', minutes: 'local' }
const STT_LOCAL_MINUTES_CLOUD: CoreLaneSnapshot = { remoteStt: 'local', myStt: 'local', translation: 'local', minutes: 'cloud' }
/**
 * lane の形。`remoteStt/myStt = 'cloud'` は**現行の製品経路では起きない**(S69-2: 選択可能 8 言語は
 * すべて Apple 対応で端末内固定)。歴史的 ID・将来の解禁に備えた安全側の過大近似として残す。
 */
const LANES: Record<string, CoreLaneSnapshot> = {
  cloud: CLOUD, local: LOCAL_ACTIVE, minutesLocal: MINUTES_ONLY_LOCAL, sttLocalMinutesCloud: STT_LOCAL_MINUTES_CLOUD
}
/** lane readiness は production と同じ形(S69-2 を「stt lane は cloud か local(Apple 対応)」で近似) */
const laneReadiness = (lanes: CoreLaneSnapshot) => ({
  stt: lanes.remoteStt !== 'unavailable' && lanes.myStt !== 'unavailable' && lanes.remoteStt !== 'stopping',
  minutes: lanes.minutes === 'cloud'
})

// ---- 保留できる port ----------------------------------------------------------------

interface Held { effect: BoostEffect; resolve: (value: unknown) => void; reject: (error: Error) => void }

class ControlledPorts implements BoostPorts {
  held = new Map<BoostEffect['kind'], Held>()
  mode: 'local' | 'cloud' = 'local'
  lanesNow: CoreLaneSnapshot = IDLE_LOCAL_LANES
  idle = true
  meetingActive = false
  published: MeetingProcessingState | null = null
  cloudEffectIntents: string[] = []
  reconciler: BoostReconciler | null = null

  private hold<T>(effect: BoostEffect): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.held.set(effect.kind, { effect, resolve: resolve as (value: unknown) => void, reject })
    })
  }
  resolveEntry(trigger: 'user' | 'automatic'): Promise<BoostEntry> { return this.hold({ kind: 'resolve_entry', trigger }) }
  applyProvider(mode: 'local' | 'cloud'): Promise<'local' | 'cloud'> {
    if (mode === 'cloud') this.cloudEffectIntents.push(`apply_cloud:${this.reconciler?.currentIntent().kind}`)
    return this.hold({ kind: 'apply_provider', mode })
  }
  startSession(epoch: number): Promise<CloudSessionFact> {
    this.cloudEffectIntents.push(`start_session:${this.reconciler?.currentIntent().kind}`)
    return this.hold({ kind: 'start_session', epoch })
  }
  stopSession(): Promise<void> { return this.hold({ kind: 'stop_session' }) }
  runCleanup(cause: BoostLeaveCause): Promise<void> { return this.hold({ kind: 'run_cleanup', cause }) }
  lanes(): CoreLaneSnapshot { return this.meetingActive ? this.lanesNow : IDLE_LOCAL_LANES }
  providerMode(): 'local' | 'cloud' { return this.mode }
  speakIdle(): boolean { return this.idle }
  publish(state: MeetingProcessingState): void { this.published = state }
}

// ---- action(枝) --------------------------------------------------------------------

type Action = { id: string; group: 'command' | 'fact' | 'effect'; run: (p: ControlledPorts, r: BoostReconciler) => void | Promise<void> }

let generation = 0
function actionsFor(ports: ControlledPorts, reconciler: BoostReconciler): Action[] {
  const facts = reconciler.currentFacts()
  const intent = reconciler.currentIntent()
  const out: Action[] = []
  // ① command
  out.push({ id: 'cmd:boostPressed(confirmed)', group: 'command', run: (_p, r) => { r.boostPressed({ confirmed: true }) } })
  out.push({ id: 'cmd:boostPressed(unconfirmed)', group: 'command', run: (_p, r) => { r.boostPressed({ confirmed: false }) } })
  if (intent.kind === 'requested' && !intent.confirmed) out.push({ id: 'cmd:boostConfirmed', group: 'command', run: (_p, r) => { r.boostConfirmed() } })
  out.push({ id: 'cmd:localPressed', group: 'command', run: (_p, r) => { r.localPressed() } })
  out.push({ id: 'cmd:refreshEntry(user)', group: 'command', run: (_p, r) => { r.refreshEntry('user') } })
  out.push({ id: 'cmd:refreshEntry(automatic)', group: 'command', run: (_p, r) => { r.refreshEntry('automatic') } })
  if (!ports.meetingActive) {
    out.push({ id: 'cmd:meetingStarted', group: 'command', run: (p, r) => { p.meetingActive = true; p.lanesNow = LOCAL_ACTIVE; r.meetingStarted(meetingScope(generation, `m-${generation}`)) } })
  } else if (facts.meeting === 'active') {
    out.push({ id: 'cmd:meetingEnded', group: 'command', run: (p, r) => { p.meetingActive = false; generation += 1; void r.meetingEnded(meetingScope(generation, null)) } })
  }
  if (intent.kind !== 'none' && !(intent.kind === 'revoked' && intent.cause === 'authority_lost')) {
    out.push({ id: 'cmd:authorityLost', group: 'command', run: (_p, r) => { r.authorityLost(facts.accountEpoch + 1) } })
  }
  if (intent.kind === 'revoked' && intent.cause === 'authority_lost') {
    out.push({ id: 'cmd:accountCleanupCompleted', group: 'command', run: (_p, r) => { r.accountCleanupCompleted() } })
  }
  // ② 外部の事実
  for (const [name, entry] of Object.entries(ENTRY_CATALOG)) {
    out.push({ id: `fact:entry=${name}`, group: 'fact', run: (_p, r) => { r.reportEntry(entry) } })
  }
  const epoch = facts.session.kind === 'absent' ? null : facts.session.epoch
  if (epoch !== null) {
    out.push({ id: 'fact:session=ready', group: 'fact', run: (_p, r) => { r.reportSession({ kind: 'ready', epoch }) } })
    out.push({ id: 'fact:session=absent', group: 'fact', run: (_p, r) => { r.reportSession({ kind: 'absent' }) } })
    for (const reason of REASONS) for (const retry of RETRIES) {
      out.push({ id: `fact:session=failed(${reason},${retry})`, group: 'fact', run: (_p, r) => { r.reportSession({ kind: 'failed', epoch, reason, retry }) } })
    }
  }
  for (const s of SIMUL) out.push({ id: `fact:simultaneous=${s}`, group: 'fact', run: (_p, r) => { r.reportSimultaneous(s) } })
  if (ports.meetingActive) {
    for (const [name, lanes] of Object.entries(LANES)) {
      out.push({ id: `fact:lanes=${name}`, group: 'fact', run: (p, r) => { p.lanesNow = lanes; r.kick('lanes') } })
    }
  }
  out.push({ id: `fact:speakIdle=${!ports.idle}`, group: 'fact', run: (p, r) => { p.idle = !p.idle; r.kick('speak') } })
  out.push({ id: `fact:providerDrift=${ports.mode === 'cloud' ? 'local' : 'cloud'}`, group: 'fact', run: (p, r) => { p.mode = p.mode === 'cloud' ? 'local' : 'cloud'; r.kick('provider') } })
  // ③ 飛行中の効果の完了(全 outcome)
  for (const [kind, held] of ports.held) {
    const complete = (label: string, fn: (h: Held, p: ControlledPorts) => void): Action => ({
      id: `effect:${kind}=${label}`, group: 'effect', run: (p) => { const h = p.held.get(kind); if (!h) return; p.held.delete(kind); fn(h, p) }
    })
    switch (kind) {
      case 'resolve_entry':
        for (const [name, entry] of Object.entries(ENTRY_CATALOG)) out.push(complete(name, (h) => h.resolve(entry)))
        out.push(complete('throw', (h) => h.reject(new Error('resolve failed'))))
        break
      case 'apply_provider': {
        const requested = (held.effect as Extract<BoostEffect, { kind: 'apply_provider' }>).mode
        const other = requested === 'cloud' ? 'local' : 'cloud'
        out.push(complete(`ok(${requested})`, (h, p) => { p.mode = requested; h.resolve(requested) }))
        out.push(complete(`unchanged(${other})`, (h, p) => { p.mode = other; h.resolve(other) }))
        out.push(complete('throw', (h) => h.reject(new Error('apply failed'))))
        break
      }
      case 'start_session': {
        const e = (held.effect as Extract<BoostEffect, { kind: 'start_session' }>).epoch
        out.push(complete('ready', (h) => h.resolve({ kind: 'ready', epoch: e })))
        out.push(complete('starting', (h) => h.resolve({ kind: 'starting', epoch: e })))
        for (const reason of REASONS) for (const retry of RETRIES) out.push(complete(`failed(${reason},${retry})`, (h) => h.resolve({ kind: 'failed', epoch: e, reason, retry })))
        out.push(complete('throw', (h) => h.reject(new Error('start failed'))))
        break
      }
      case 'stop_session':
        out.push(complete('ok', (h) => h.resolve(undefined)))
        out.push(complete('throw', (h) => h.reject(new Error('stop failed'))))
        break
      case 'run_cleanup':
        out.push(complete('ok', (h, p) => { p.mode = 'local'; h.resolve(undefined) }))
        out.push(complete('throw', (h) => h.reject(new Error('cleanup failed'))))
        break
    }
  }
  return out
}

// ---- 探索 -----------------------------------------------------------------------------

const tick = () => new Promise<void>((resolve) => setImmediate(resolve))
async function drain(): Promise<void> { for (let i = 0; i < 4; i += 1) await tick() }

function fresh(): { ports: ControlledPorts; reconciler: BoostReconciler } {
  const ports = new ControlledPorts()
  const reconciler = new BoostReconciler(ports, { laneReadiness, settleTimeoutMs: 60_000 })
  ports.reconciler = reconciler
  reconciler.start()
  return { ports, reconciler }
}

async function replay(path: string[]): Promise<{ ports: ControlledPorts; reconciler: BoostReconciler }> {
  generation = 0
  const sys = fresh()
  await drain()
  for (const id of path) {
    const action = actionsFor(sys.ports, sys.reconciler).find((a) => a.id === id)
    if (!action) throw new Error(`replay: action ${id} unavailable`)
    await action.run(sys.ports, sys.reconciler)
    await drain()
  }
  return sys
}

export interface StateRecord {
  key: string
  kind: MeetingProcessingState['kind']
  intent: string
  busy: boolean
  inflight: string[]
  facts: unknown
  path: string[]
  /** 全 action を展開済みか(未展開=探索の縁。出口判定では楽観的に「出口あり」と扱う) */
  expanded: boolean
  transitions: Record<string, string>
}

export interface Finding { oracle: string; state: string; detail: string; path: string[] }
export interface ExploreOptions { maxDepth: number; maxStates: number; log?: (line: string) => void }
export interface ExploreResult {
  states: Map<string, StateRecord>
  findings: Finding[]
  questions: Map<string, { detail: string; path: string[] }>
  expansions: number
  elapsedMs: number
  reportMarkdown: string
  questionsMarkdown: string
}

function keyOf(ports: ControlledPorts, reconciler: BoostReconciler): string {
  const f = reconciler.currentFacts()
  const s = reconciler.snapshot()
  return JSON.stringify({
    i: reconciler.currentIntent(), k: s.kind, m: f.meeting, e: f.entry, er: f.entryResolving, se: f.session, l: f.lanes,
    pm: f.providerMode, si: f.speakIdle, sim: f.simultaneous, c: f.cleanup, held: [...ports.held.keys()].sort(),
    pa: ports.meetingActive, pl: ports.lanesNow, pmode: ports.mode, pidle: ports.idle
  })
}

function check(ports: ControlledPorts, reconciler: BoostReconciler, path: string[], findings: Finding[], questions: Map<string, { detail: string; path: string[] }>): void {
  const state = reconciler.snapshot()
  const facts = reconciler.currentFacts()
  const intent = reconciler.currentIntent()
  const presentation = processingPresentation(state)
  const key = keyOf(ports, reconciler)
  const inflight = ports.held.size
  // O1
  if (presentation.boostBusy && inflight === 0) {
    const justified =
      (state.kind === 'boost_admitting' && state.stage === 'awaiting_confirmation') ||
      (state.kind === 'boost_starting' && (!facts.speakIdle || facts.session.kind === 'starting')) ||
      (state.kind === 'local' && facts.entry.kind === 'checking' && facts.entryResolving)
    if (!justified) findings.push({ oracle: 'O1 busy-terminal', state: key, detail: `${state.kind} busy のまま、飛行中の効果なし: ${JSON.stringify(facts)}`, path })
    else {
      const q = state.kind === 'boost_starting' && facts.session.kind === 'starting'
        ? 'session=starting を ready/failed へ終端させる**非同期の書き手**は誰か(Personal: settle 監視 / Commercial: relay hook)。その書き手が呼ばれない経路(例外・途中の meetingEnded・epoch ずれ)は無いか'
        : state.kind === 'boost_starting'
          ? 'speakIdle=false を true にする書き手(speak の idle 遷移 → kick)は必ず呼ばれるか。speak が idle にならない上限(config.boost.speakIdleWaitMs)はこの待ちに効いているか'
          : 'awaiting_confirmation を解く操作(boostConfirmed / localPressed)は UI に常に見えているか'
      questions.set(`busy:${state.kind}:${facts.session.kind}:${facts.speakIdle}`, { detail: q, path })
    }
  }
  if (state.kind === 'boost_starting' && facts.speakIdle && facts.session.kind !== 'starting' && inflight === 0) {
    findings.push({ oracle: 'O1 stuck-starting', state: key, detail: `依存が無いのに boost_starting: ${JSON.stringify(facts)}`, path })
  }
  // O2
  if (state.kind === 'boost_active' && ports.mode !== 'cloud') findings.push({ oracle: 'O2 active≠cloud', state: key, detail: `provider=${ports.mode}`, path })
  // S20-1: provider の切替は逐次通訳の idle 境界だけ。speak が busy の間は差分が残ってよい(idle で kick → apply_provider)
  if (state.kind === 'boost_ready' && facts.speakIdle && ports.mode !== 'local' && inflight === 0) findings.push({ oracle: 'O2 ready≠local', state: key, detail: `provider=${ports.mode}`, path })
  if (state.kind === 'local' && facts.speakIdle && ports.mode !== 'local' && inflight === 0) findings.push({ oracle: 'O2 local≠local', state: key, detail: `provider=${ports.mode}`, path })
  // O3
  for (const record of ports.cloudEffectIntents) {
    if (!record.endsWith(':admitted')) findings.push({ oracle: 'O3 cloud-effect-without-admission', state: key, detail: record, path })
  }
  ports.cloudEffectIntents.length = 0
  // O4
  if (state.kind === 'boost_degraded' && state.recovery === 'none' && state.reason !== 'account_blocked') {
    findings.push({ oracle: 'O4 recovery=none', state: key, detail: `reason=${state.reason}`, path })
  }
  // O6
  if (intent.kind === 'none' && state.kind !== 'local') findings.push({ oracle: 'O6 intent/state', state: key, detail: `intent=none kind=${state.kind}`, path })
  if ((state.kind === 'boost_active' || state.kind === 'boost_starting' || state.kind === 'boost_ready' || state.kind === 'boost_degraded') && intent.kind !== 'admitted') {
    findings.push({ oracle: 'O6 intent/state', state: key, detail: `intent=${intent.kind} kind=${state.kind}`, path })
  }
  // 縮退状態は AI 読解の対象(理由ごとに 1 件)
  if (state.kind === 'boost_degraded') {
    questions.set(`degraded:${state.reason}:${state.recovery}:${state.meeting}`, {
      detail: `boost_degraded(${state.reason}, recovery=${state.recovery}, meeting=${state.meeting})。recovery が automatic_bounded なら「再試行して ready を届ける port の書き手」、after_user_action なら「UI のボタン(action)が実際に呼ぶ main の command」、none なら「サポート導線で解決できる理由か」を実装で確認する`,
      path
    })
  }
}

export async function explore(options: ExploreOptions): Promise<ExploreResult> {
  const { maxDepth, maxStates } = options
  const log = options.log ?? (() => undefined)
  const states = new Map<string, StateRecord>()
  const findings: Finding[] = []
  const questions = new Map<string, { detail: string; path: string[] }>()
  const seenFindings = new Set<string>()
  const queue: string[][] = [[]]
  const startedAt = Date.now()
  let expansions = 0

  const root = await replay([])
  const rootKey = keyOf(root.ports, root.reconciler)
  states.set(rootKey, record(root, [], rootKey))
  check(root.ports, root.reconciler, [], findings, questions)

  while (queue.length > 0 && states.size < maxStates) {
    const path = queue.shift()!
    if (path.length >= maxDepth) continue
    const base = await replay(path)
    const baseKey = keyOf(base.ports, base.reconciler)
    const baseRecord = states.get(baseKey)
    if (!baseRecord) continue
    for (const action of actionsFor(base.ports, base.reconciler)) {
      expansions += 1
      const sys = await replay(path)
      await action.run(sys.ports, sys.reconciler)
      await drain()
      const key = keyOf(sys.ports, sys.reconciler)
      baseRecord.transitions[action.id] = key
      const next = [...path, action.id]
      if (!states.has(key)) {
        states.set(key, record(sys, next, key))
        const before = findings.length
        check(sys.ports, sys.reconciler, next, findings, questions)
        for (let i = before; i < findings.length; i += 1) {
          const sig = `${findings[i].oracle}|${findings[i].detail}`
          if (seenFindings.has(sig)) { findings.splice(i, 1); i -= 1 } else seenFindings.add(sig)
        }
        queue.push(next)
      }
    }
    baseRecord.expanded = true
    if (expansions % 2000 === 0) log(`explored states=${states.size} queue=${queue.length} expansions=${expansions} t=${((Date.now() - startedAt) / 1000).toFixed(0)}s`)
  }

  // O5 出口: command + 効果完了だけで local(飛行中なし)へ到達できるか(探索済みグラフ上の逆探索)。
  // 未展開の状態(探索の縁)は楽観的に出口ありと扱い、深さ打ち切りを違反と誤認しない
  const exits = new Set<string>()
  for (const s of states.values()) if ((s.kind === 'local' && s.inflight.length === 0) || !s.expanded) exits.add(s.key)
  let grown = true
  while (grown) {
    grown = false
    for (const s of states.values()) {
      if (exits.has(s.key)) continue
      for (const [action, target] of Object.entries(s.transitions)) {
        if (!action.startsWith('fact:') && exits.has(target)) { exits.add(s.key); grown = true; break }
      }
    }
  }
  const noExit = [...states.values()].filter((s) => !exits.has(s.key))
  for (const s of noExit) findings.push({ oracle: 'O5 no-exit-without-external-fact', state: s.key, detail: `${s.kind} intent=${s.intent} inflight=${s.inflight.join(',')} facts=${JSON.stringify(s.facts)}`, path: s.path })

  const elapsedMs = Date.now() - startedAt
  const kinds = new Map<string, number>()
  for (const s of states.values()) kinds.set(s.kind, (kinds.get(s.kind) ?? 0) + 1)
  const transitions = [...states.values()].reduce((n, s) => n + Object.keys(s.transitions).length, 0)
  const expandedCount = [...states.values()].filter((s) => s.expanded).length
  const reportMarkdown = [
    `# Boost 状態機械の網羅探索(${new Date().toISOString()})`, '',
    `- 探索: depth ≤ ${maxDepth}、状態 ${states.size}(全展開 ${expandedCount})、遷移 ${transitions}、展開 ${expansions}、${(elapsedMs / 1000).toFixed(1)}s`,
    `- 状態種別: ${[...kinds.entries()].map(([k, n]) => `${k}=${n}`).join(', ')}`,
    `- 違反: ${findings.length}(O5 no-exit ${noExit.length})`, '',
    '## 違反(oracle ごと、最短経路つき)', '',
    ...(findings.length === 0 ? ['なし'] : findings.map((f) => `- **${f.oracle}** — ${f.detail}\n  - 経路: ${f.path.join(' → ') || '(初期状態)'}`)),
    '', '## 分岐の在庫(状態 × action → 到達状態種別)', '',
    '| 状態種別 | action 群 | 到達状態種別の分布 |', '|---|---|---|',
    ...summarizeTransitions(states)
  ].join('\n')
  const questionsMarkdown = [
    `# AI 読解へ渡す分岐と問い(${questions.size} 件)`, '',
    '機械では「誰がこの事実を届けるか」「UI のボタンが本当にその command を呼ぶか」は判定できない。',
    '各項目について実装(BoostRuntime / AudioRuntime / listen / relay / renderer)を読み、書き手の有無・呼ばれない経路・上限の有無を答える。', '',
    ...[...questions.entries()].map(([k, q]) => `## ${k}\n\n${q.detail}\n\n- 到達経路: ${q.path.join(' → ') || '(初期状態)'}\n`)
  ].join('\n')
  return { states, findings, questions, expansions, elapsedMs, reportMarkdown, questionsMarkdown }
}

function record(sys: { ports: ControlledPorts; reconciler: BoostReconciler }, path: string[], key: string): StateRecord {
  const state = sys.reconciler.snapshot()
  return {
    key, kind: state.kind, intent: sys.reconciler.currentIntent().kind, busy: processingPresentation(state).boostBusy,
    inflight: [...sys.ports.held.keys()], facts: sys.reconciler.currentFacts(), path, expanded: false, transitions: {}
  }
}

function summarizeTransitions(states: Map<string, StateRecord>): string[] {
  const table = new Map<string, Map<string, number>>()
  for (const s of states.values()) {
    for (const [action, target] of Object.entries(s.transitions)) {
      const group = action.split(/[:=(]/u)[0] + ':' + action.split(/[:=(]/u)[1]
      const row = `${s.kind} | ${group}`
      const dist = table.get(row) ?? new Map<string, number>()
      const targetKind = states.get(target)?.kind ?? '?'
      dist.set(targetKind, (dist.get(targetKind) ?? 0) + 1)
      table.set(row, dist)
    }
  }
  return [...table.entries()].sort().map(([row, dist]) => `| ${row} | ${[...dist.entries()].map(([k, n]) => `${k}×${n}`).join(', ')} |`)
}

