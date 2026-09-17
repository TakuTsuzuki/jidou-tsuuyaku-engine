/**
 * 実行時の網羅探索(AP-97 の層を機械の対象に入れる)。
 *
 * scripts/lib/boostExplorer.ts は調停器だけを列挙し、port の内側(listen の非同期な lane 確立・
 * OpenAI probe の遅延/失敗・STT 再起動の自動復帰)はモデル外だった。AP-97 はそこに居た。
 * ここでは **本物の ListenPipeline + 本物の BoostRuntime/BillingRuntime + 本物の調停器** を、
 * STT/LLM/翻訳だけ fake にして仮想時計で回し、
 *   ① 利用者の command(会議開始・停止・クラウド ON/OFF・入場再確認)
 *   ② 環境の分岐(STT 開始失敗/復帰・稼働中 session の失敗・LLM=cloud/local/遅延/無し・到達性 ok/断)
 *   ③ 時間の経過(+1s / +5s / +25s / +70s)
 * を各状態から全部枝分かれさせ(BFS・重複除去)、全状態で検査する:
 *   T1/T2 +25s/+70s 経過後に busy(admitting/starting)が残らない(誰も終端させない待ち・settle 20s の上限)
 *   T3 boost_active ⇒ 実効 provider=cloud ∧ listen.cloudCoreReady()
 *   T4 会議中フラグの一致: facts.meeting=active ⇔ listen.listening(遷移中は除く)
 *   T5 provider-effects hold は boost_starting の外に残らない(R9)
 *   T6 全状態から command+時間だけで「停止・local・静止」へ戻れる
 *   T7 recovery=none は account_blocked だけ(O4)
 *   T8 停止中の local で実効 provider が cloud のまま残らない
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import type { AppStatus } from '@shared/types'
import { processingPresentation, type MeetingProcessingState } from '@shared/processingState'

const harness = vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs')
  const { tmpdir } = require('node:os') as typeof import('node:os')
  const { join } = require('node:path') as typeof import('node:path')
  return { userDataDir: mkdtempSync(join(tmpdir(), 'boost-explore-runtime-')), hydrate: null as null | ((o?: { retry?: boolean }) => Promise<void>) }
})

vi.mock('electron', () => ({
  app: { getPath: () => harness.userDataDir, isPackaged: false, getLocale: () => 'ja', on: () => undefined },
  dialog: { showErrorBox: vi.fn(), showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
  Notification: class { static isSupported(): boolean { return false } }
}))
vi.mock('../../src/main/settings', () => import('../helpers/settingsMock'))
vi.mock('../../src/main/pipeline/stt', () => import('../helpers/listenSttMock'))
vi.mock('../../src/main/pipeline/llm', () => import('../helpers/llmModeMock'))
vi.mock('../../src/main/pipeline/translate/openai', () => import('../helpers/translatorMock'))
vi.mock('../../src/main/pipeline/minutes/LiveMinutesGenerator', () => ({
  LiveMinutesGenerator: class {
    async update(): Promise<object> { return { currentIssue: '', points: [], decisions: [], openQuestions: [] } }
    replaceLlm(): void { /* noop */ }
  }
}))
vi.mock('@edition/main', () => ({
  EDITION: 'personal',
  createCommercialEdition: () => ({
    relay: null, managedLlm: null, install: () => undefined, setBillingEventSink: () => undefined,
    hydrateCredential: (options?: { retry?: boolean }) => harness.hydrate?.(options) ?? Promise.resolve(),
    replaceDirectProviderCredential: async () => undefined, recoverPurchase: async () => undefined, handleDeepLink: async () => undefined
  })
}))

import { listenSessions, resetListenSttMock, setListenSttName, setListenSttStartError } from '../helpers/listenSttMock'
import { getProcessingMode, llmPlan, resetLlmModeMock, setLlmPlan, type LlmPlanKnob } from '../helpers/llmModeMock'
import { resetSettingsMock } from '../helpers/settingsMock'
import { resetTranslatorMock } from '../helpers/translatorMock'
import { ListenPipeline } from '../../src/main/listen'
import { setLanguageRuntime, setListen, setPrepareFeatureStart, setSpeak } from '../../src/main/runtime/compositionState'
import {
  bootCloudAuthority, bootCommercialEdition, bootProcessingStateOwner, checkBoostEntry, meetingStartedForBoost,
  processingSnapshot, restoreDefaultProcessingMode, setMeetingProcessingMode
} from '../../src/main/runtime/BillingRuntime'
import { boostJournal } from '../../src/main/runtime/BoostRuntime'
import { getCloudHealth } from '../../src/main/cloudHealth'
import { setOpenAiCredentialAccessBlocked, setStoredOpenAiApiKey } from '../../src/main/credentials'

// ---- 環境のつまみ(分岐の正本) ---------------------------------------------------------
interface Knobs { stt: 'ok' | 'fail'; llm: LlmPlanKnob; cloud: 'ok' | 'fail' }
let knobs: Knobs = { stt: 'ok', llm: 'cloud', cloud: 'ok' }
let listen: ListenPipeline

const speak = {
  phaseNow: () => 'idle' as const, waitUntilIdle: async () => undefined, stopForLocalMode: async () => undefined,
  stopLive: async () => undefined, cancel: () => undefined, stopForMeetingEnd: async () => undefined
}

async function microtasks(n = 12): Promise<void> { for (let i = 0; i < n; i += 1) await Promise.resolve() }
/** 仮想時計は進めず、microtask と即時タイマー(0ms)だけ流す */
async function drain(): Promise<void> {
  for (let i = 0; i < 4; i += 1) { await microtasks(); await vi.advanceTimersByTimeAsync(0) }
}

async function fresh(): Promise<void> {
  vi.clearAllTimers()
  knobs = { stt: 'ok', llm: 'cloud', cloud: 'ok' }
  resetListenSttMock(); resetLlmModeMock(); resetTranslatorMock(); resetSettingsMock({ processingMode: 'local', uiLanguage: 'ja' })
  setListenSttStartError(null); setListenSttName('apple-speech'); setLlmPlan('cloud')
  const win = { webContents: { send: () => undefined } } as unknown as BrowserWindow
  listen = new ListenPipeline(() => win)
  setListen(listen); setSpeak(speak as never); setLanguageRuntime(null); setPrepareFeatureStart(async () => true)
  setStoredOpenAiApiKey('sk-explore'); setOpenAiCredentialAccessBlocked(false)
  // cloudHealth は module singleton。前回の replay の購読を落としてから boot する(蓄積すると O(replay) で遅くなる)
  ;(getCloudHealth() as unknown as { listeners: unknown[] }).listeners.length = 0
  bootCommercialEdition({ processingMode: 'local' } as never)
  bootProcessingStateOwner({ personalSessionSettleMs: 20_000 })
  bootCloudAuthority()
  getCloudHealth().refresh()
  await drain()
}

// ---- action ---------------------------------------------------------------------------
interface Action { id: string; group: 'cmd' | 'env' | 'time'; run: () => Promise<void> | void }
const swallow = (p: Promise<unknown>): void => { void p.catch(() => undefined) }

function actions(): Action[] {
  const status = listen.getStatus()
  const out: Action[] = []
  if (!status.listening) {
    out.push({ id: 'cmd:start(ja/ja)', group: 'cmd', run: async () => { swallow(meetingStartedForBoost()); await listen.start({ meetingLang: 'ja', myLang: 'ja' }) } })
    out.push({ id: 'cmd:start(en/ja)', group: 'cmd', run: async () => { swallow(meetingStartedForBoost()); await listen.start({ meetingLang: 'en', myLang: 'ja' }) } })
  } else {
    out.push({ id: 'cmd:stop', group: 'cmd', run: async () => { await listen.stop(); swallow(restoreDefaultProcessingMode()) } })
  }
  out.push({ id: 'cmd:cloud', group: 'cmd', run: () => swallow(setMeetingProcessingMode('cloud')) })
  out.push({ id: 'cmd:local', group: 'cmd', run: () => swallow(setMeetingProcessingMode('local')) })
  out.push({ id: 'cmd:checkEntry', group: 'cmd', run: () => swallow(checkBoostEntry()) })
  // 環境: 以降の STT start の成否 / 稼働中 session の失敗 / LLM の結果 / 到達性
  out.push({ id: `env:stt=${knobs.stt === 'ok' ? 'fail' : 'ok'}`, group: 'env', run: () => { knobs.stt = knobs.stt === 'ok' ? 'fail' : 'ok'; setListenSttStartError(knobs.stt === 'fail' ? new Error('stt start failed') : null) } })
  if (status.listening && listenSessions.length > 0) {
    out.push({ id: 'env:sttSessionFail', group: 'env', run: () => { listenSessions.at(-1)?.fail(new Error('ws closed')) } })
  }
  for (const plan of ['cloud', 'local', 'delayed', 'none'] as const) {
    if (plan !== knobs.llm) out.push({ id: `env:llm=${plan}`, group: 'env', run: () => { knobs.llm = plan; setLlmPlan(plan, 3_000) } })
  }
  out.push({ id: `env:cloud=${knobs.cloud === 'ok' ? 'fail' : 'ok'}`, group: 'env', run: () => { knobs.cloud = knobs.cloud === 'ok' ? 'fail' : 'ok'; getCloudHealth().noteApiFailure() } })
  for (const ms of [1_000, 5_000, 25_000, 70_000]) {
    out.push({ id: `time:+${ms / 1000}s`, group: 'time', run: async () => { await vi.advanceTimersByTimeAsync(ms) } })
  }
  return out
}

// ---- 状態キーと検査 -------------------------------------------------------------------
function facts(): Record<string, unknown> {
  // BillingRuntime は reconciler を公開しないので、snapshot と journal から観測できる範囲 + listen の実態で鍵を作る
  const state = processingSnapshot()
  const status: AppStatus = listen.getStatus()
  return {
    kind: state.kind,
    entry: state.kind === 'local' ? state.entry : null,
    reason: state.kind === 'boost_degraded' ? `${state.reason}/${state.recovery}` : null,
    stage: state.kind === 'boost_admitting' ? state.stage : null,
    meeting: 'meeting' in state ? state.meeting : null,
    cleanup: state.kind === 'boost_leaving' ? state.cleanup : null,
    listening: status.listening, sttReady: status.sttReady,
    lanes: listen.processingLaneSnapshot(), mode: getProcessingMode(), held: listen.providerEffectsHeld(),
    knobs: { ...knobs, llm: llmPlan() }, timers: vi.getTimerCount() > 0, journalLast: boostJournal().at(-1)?.effects ?? []
  }
}
const keyOf = (): string => JSON.stringify(facts())

interface Finding { oracle: string; detail: string; path: string[] }
function check(path: string[], findings: Finding[], lastAction: string | null): void {
  const state = processingSnapshot()
  const status = listen.getStatus()
  const busy = processingPresentation(state).boostBusy
  // cloudHealth の定期 probe タイマーは常に居るので「タイマー 0」では静止を測れない。
  // 「十分な時間(settle 20s / deadline 60s を超える)が経った直後」を静止の代理にする
  const settledByTime = lastAction === 'time:+25s' || lastAction === 'time:+70s'
  const f = facts()
  const push = (oracle: string, detail: string): void => { findings.push({ oracle, detail: `${detail} :: ${JSON.stringify(f)}`, path }) }
  if (settledByTime && busy && !(state.kind === 'boost_admitting' && state.stage === 'awaiting_confirmation')) {
    push('T1/T2 busy-outlived-settle', `${lastAction} 後も ${state.kind}(busy)`)
  }
  if (state.kind === 'boost_active' && (getProcessingMode() !== 'cloud' || !listen.cloudCoreReady())) push('T3 active≠cloud-core', `mode=${getProcessingMode()} coreReady=${listen.cloudCoreReady()}`)
  if (settledByTime && 'meeting' in state && state.meeting !== 'ending') {
    if ((state.meeting === 'active') !== status.listening) push('T4 meeting-flag-mismatch', `facts.meeting=${state.meeting} listening=${status.listening}`)
  }
  if (settledByTime && listen.providerEffectsHeld() && state.kind !== 'boost_starting') push('T5 hold-outside-starting', `hold=true kind=${state.kind}`)
  if (state.kind === 'boost_degraded' && state.recovery === 'none' && state.reason !== 'account_blocked') push('T7 recovery=none', `reason=${state.reason}`)
  if (settledByTime && state.kind === 'local' && !status.listening && getProcessingMode() !== 'local') push('T8 idle-local≠provider-local', `mode=${getProcessingMode()}`)
}

interface Rec { key: string; kind: string; path: string[]; expanded: boolean; quiescentLocalStopped: boolean; transitions: Record<string, string> }

async function replay(path: string[]): Promise<void> {
  await fresh()
  for (const id of path) {
    const action = actions().find((a) => a.id === id)
    if (!action) throw new Error(`replay: ${id} unavailable`)
    await action.run()
    await drain()
  }
}

describe('実行時の網羅探索(本物の listen + BoostRuntime + 調停器、fake provider、仮想時計)', () => {
  beforeAll(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    vi.stubGlobal('fetch', async () => { if (knobs.cloud === 'fail') throw new TypeError('fetch failed'); return { ok: true, status: 200 } })
  })
  afterAll(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

  it('depth 3: 全状態で T1〜T7 が成立し、command+時間だけで停止・local・静止へ戻れる', async () => {
    const maxDepth = Number(process.env.JIDO_EXPLORE_RUNTIME_DEPTH ?? 3)
    const maxStates = Number(process.env.JIDO_EXPLORE_RUNTIME_STATES ?? 1_500)
    const budgetMs = Number(process.env.JIDO_EXPLORE_RUNTIME_BUDGET_MS ?? 240_000)
    const startedAt = performance.now()
    const states = new Map<string, Rec>()
    const findings: Finding[] = []
    const seen = new Set<string>()
    const queue: string[][] = [[]]
    let expansions = 0

    await replay([])
    const rootKey = keyOf()
    states.set(rootKey, { key: rootKey, kind: processingSnapshot().kind, path: [], expanded: false, quiescentLocalStopped: isExit(), transitions: {} })
    check([], findings, null)

    while (queue.length > 0 && states.size < maxStates && performance.now() - startedAt < budgetMs) {
      const path = queue.shift()!
      if (path.length >= maxDepth) continue
      await replay(path)
      const base = states.get(keyOf())
      if (!base) continue
      for (const action of actions()) {
        expansions += 1
        await replay(path)
        await action.run()
        await drain()
        const key = keyOf()
        base.transitions[action.id] = key
        const next = [...path, action.id]
        if (!states.has(key)) {
          states.set(key, { key, kind: processingSnapshot().kind, path: next, expanded: false, quiescentLocalStopped: isExit(), transitions: {} })
          const before = findings.length
          check(next, findings, action.id)
          for (let i = before; i < findings.length; i += 1) {
            const sig = `${findings[i].oracle}|${findings[i].detail.split(' :: ')[0]}`
            if (seen.has(sig)) { findings.splice(i, 1); i -= 1 } else seen.add(sig)
          }
          queue.push(next)
        }
      }
      base.expanded = true
    }

    // T6 出口: command + time だけで「停止・local・静止」へ(探索の縁は楽観)
    const exits = new Set<string>()
    for (const s of states.values()) if (s.quiescentLocalStopped || !s.expanded) exits.add(s.key)
    let grown = true
    while (grown) {
      grown = false
      for (const s of states.values()) {
        if (exits.has(s.key)) continue
        for (const [action, target] of Object.entries(s.transitions)) {
          if (!action.startsWith('env:') && exits.has(target)) { exits.add(s.key); grown = true; break }
        }
      }
    }
    for (const s of states.values()) if (!exits.has(s.key)) findings.push({ oracle: 'T6 no-exit', detail: s.key, path: s.path })

    const kinds = new Map<string, number>()
    for (const s of states.values()) kinds.set(s.kind, (kinds.get(s.kind) ?? 0) + 1)
    const summary = [
      `states=${states.size} expanded=${[...states.values()].filter((s) => s.expanded).length} expansions=${expansions} elapsed=${((performance.now() - startedAt) / 1000).toFixed(1)}s`,
      `kinds=${[...kinds.entries()].map(([k, n]) => `${k}:${n}`).join(' ')}`,
      ...findings.map((f) => `- ${f.oracle}: ${f.detail.slice(0, 600)}\n    path: ${f.path.join(' → ') || '(root)'}`)
    ].join('\n')
    console.log(summary)
    expect(states.size).toBeGreaterThan(maxDepth >= 3 ? 50 : 20)
    // 探索が空回りしていないこと: boost_active に到達している
    expect(kinds.get('boost_active') ?? 0, 'boost_active に到達しない(探索器か harness の欠陥)').toBeGreaterThan(0)
    expect(findings, summary).toEqual([])
  }, 1_200_000)
})

/** 出口 = 停止・local・実効 provider も local・hold 無し(cloudHealth の定期タイマーは常に居るので数えない) */
function isExit(): boolean {
  const state = processingSnapshot()
  return state.kind === 'local' && !listen.getStatus().listening && getProcessingMode() === 'local' && !listen.providerEffectsHeld()
}
