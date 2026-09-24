/**
 * 実行時の網羅探索(コア機能=背骨に絞って深く掘る)。
 *
 * owner 2026-09-17: 「適当に全部探索するんじゃなく、コア機能(ちゃんと通訳できるか・クラウドへ移行できるか・
 * 移行した後にちゃんと文字が出るか)を探索し、そこを枝刈りして深く掘れ。状態機械の実装を見て、原理的に
 * 状態が変わらないところは掘るな」。
 *
 * 構成:
 *   ① 背骨(SPINES): 製品として壊れてはいけない経路。到達状態と**文字が出ること**を直接検査する。
 *   ② 深掘り: 背骨の終端を根に、command と動的な事象と時間だけを BFS で列挙する(下の枝刈り根拠)。
 *   ③ 各状態で検査: C1/C2(コア機能=出力)と T1〜T8(状態機械の不変条件)。
 *
 * 枝刈りの根拠(実装を読んで、原理的に状態が変わらない枝を落とす):
 *   P1 環境の**静的**つまみ(LLM の結果・STT 起動可否・言語 pair)は状態の枝にしない。これらは
 *      provider を引き直す契機(会議開始・provider 切替・STT 再起動・議事録 retry)で初めて読まれるので、
 *      経路の途中で反転させても次の契機までは一切の事実を変えない。よって **構成(CONFIG)の次元**へ移し、
 *      構成ごとに独立した探索を回す。動的な事象(稼働中 session の断・到達性の変化)だけを枝に残す。
 *   P2 時間は `+1s/+5s` のような任意の刻みでなく **次のタイマー境界**へ進める(advanceTimersToNextTimer)。
 *      刻みの間にタイマーが無ければ状態は原理的に変わらないので、その枝は情報を持たない。
 *      加えて settle(20s)と deadline(60s)を跨ぐ長い刻みだけを別枝として残す。
 *   P3 `env:*SttDrop` は listening かつ session が実在するときだけ(それ以外は no-op)。
 *   P4 `cmd:checkEntry` は `boost_active` では entry=checking が active を変えない(derive D7)ので落とす。
 *   P5 会議開始の言語 pair は構成で固定する。S69-2 により**選択可能な 8 言語はすべて Apple 対応**で、
 *      どのペアでも STT lane の期待は同一(端末内固定)。等価クラスが 1 つなので pair を枝にしても
 *      状態は増えない(不変条件は tests/appleOnlyPolicy.test.ts が守る)。
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { processingPresentation } from '@shared/processingState'

const harness = vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs')
  const { tmpdir } = require('node:os') as typeof import('node:os')
  const { join } = require('node:path') as typeof import('node:path')
  return { userDataDir: mkdtempSync(join(tmpdir(), 'boost-explore-runtime-')) }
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
// 端末内翻訳レーン(Apple MT helper)は実プロセスを起こすので決定的な fake に差し替える
vi.mock('../../src/main/helperProcesses', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...(actual as Record<string, unknown>),
    getMtLane: (lane: string) => ({
      name: `fake-mt-${lane}`,
      async *translateStream(req: { text: string; targetLang: string }): AsyncGenerator<string> {
        yield `${req.targetLang}訳:${req.text}`
      }
    })
  }
})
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
    hydrateCredential: async () => undefined, replaceDirectProviderCredential: async () => undefined,
    recoverPurchase: async () => undefined, handleDeepLink: async () => undefined
  })
}))

import { listenSessions, resetListenSttMock, setListenSttName, setListenSttStartError } from '../helpers/listenSttMock'
import { getProcessingMode, resetLlmModeMock, setLlmPlan, type LlmPlanKnob } from '../helpers/llmModeMock'
import { resetSettingsMock } from '../helpers/settingsMock'
import { resetTranslatorMock } from '../helpers/translatorMock'
import { ListenPipeline } from '../../src/main/listen'
import { setLanguageRuntime, setListen, setPrepareFeatureStart, setSpeak } from '../../src/main/runtime/compositionState'
import {
  bootCloudAuthority, bootCommercialEdition, bootProcessingStateOwner, checkBoostEntry, meetingStartedForBoost,
  processingSnapshot, restoreDefaultProcessingMode, setMeetingProcessingMode
} from '../../src/main/runtime/BillingRuntime'
import { getCloudHealth } from '../../src/main/cloudHealth'
import { setOpenAiCredentialAccessBlocked, setStoredOpenAiApiKey } from '../../src/main/credentials'

// ---- 構成(P1: 静的つまみは枝にしない) --------------------------------------------------
interface Config { id: string; llm: LlmPlanKnob; stt: 'ok' | 'fail'; net: 'ok' | 'fail'; pair: import('../../src/shared/types').ListenOptions }
const APPLE_PAIR = { meetingLang: 'en' as const, myLang: 'ja' as const }
const CONFIGS: Config[] = [
  { id: 'base(llm=cloud,stt=ok,net=ok)', llm: 'cloud', stt: 'ok', net: 'ok', pair: APPLE_PAIR },
  { id: 'llm=delayed(AP-97 の型)', llm: 'delayed', stt: 'ok', net: 'ok', pair: APPLE_PAIR },
  { id: 'llm=none(議事録 lane が立たない)', llm: 'none', stt: 'ok', net: 'ok', pair: APPLE_PAIR },
  { id: 'llm=local(probe 失敗→端末内 LLM)', llm: 'local', stt: 'ok', net: 'ok', pair: APPLE_PAIR },
  { id: 'stt=fail(STT が起動しない)', llm: 'cloud', stt: 'fail', net: 'ok', pair: APPLE_PAIR },
  { id: 'net=fail(到達性なし)', llm: 'cloud', stt: 'ok', net: 'fail', pair: APPLE_PAIR }
]
let config: Config = CONFIGS[0]
let netNow: 'ok' | 'fail' = 'ok'
let listen: ListenPipeline
let probeSerial = 0

const speak = {
  phaseNow: () => 'idle' as const, waitUntilIdle: async () => undefined, stopForLocalMode: async () => undefined,
  stopLive: async () => undefined, cancel: () => undefined, stopForMeetingEnd: async () => undefined
}

async function microtasks(n = 12): Promise<void> { for (let i = 0; i < n; i += 1) await Promise.resolve() }
async function drain(): Promise<void> {
  for (let i = 0; i < 4; i += 1) { await microtasks(); await vi.advanceTimersByTimeAsync(0) }
}

async function fresh(next: Config): Promise<void> {
  vi.clearAllTimers()
  config = next
  netNow = next.net
  resetListenSttMock(); resetLlmModeMock(); resetTranslatorMock(); resetSettingsMock({ processingMode: 'local', uiLanguage: 'ja' })
  setListenSttName('apple-speech')
  setListenSttStartError(next.stt === 'fail' ? new Error('stt start failed') : null)
  setLlmPlan(next.llm, 3_000)
  const win = { webContents: { send: () => undefined } } as unknown as BrowserWindow
  listen = new ListenPipeline(() => win)
  setListen(listen); setSpeak(speak as never); setLanguageRuntime(null); setPrepareFeatureStart(async () => true)
  setStoredOpenAiApiKey('sk-explore'); setOpenAiCredentialAccessBlocked(false)
  // cloudHealth は module singleton。前回 replay の購読を落としてから boot する
  ;(getCloudHealth() as unknown as { listeners: unknown[] }).listeners.length = 0
  bootCommercialEdition({ processingMode: 'local' } as never)
  bootProcessingStateOwner({ personalSessionSettleMs: 20_000 })
  bootCloudAuthority()
  getCloudHealth().refresh()
  await drain()
}

// ---- action(P1〜P5 の枝刈り済み) --------------------------------------------------------
interface Action { id: string; run: () => Promise<void> | void }
const swallow = (p: Promise<unknown>): void => { void p.catch(() => undefined) }

function actions(): Action[] {
  const status = listen.getStatus()
  const kind = processingSnapshot().kind
  const out: Action[] = []
  if (!status.listening) out.push({ id: 'cmd:start', run: async () => { swallow(meetingStartedForBoost()); await listen.start(config.pair) } })
  else out.push({ id: 'cmd:stop', run: async () => { await listen.stop(); swallow(restoreDefaultProcessingMode()) } })
  out.push({ id: 'cmd:cloud', run: () => swallow(setMeetingProcessingMode('cloud')) })
  out.push({ id: 'cmd:local', run: () => swallow(setMeetingProcessingMode('local')) })
  if (kind !== 'boost_active') out.push({ id: 'cmd:checkEntry', run: () => swallow(checkBoostEntry()) }) // P4
  if (status.listening && listenSessions.length > 0) { // P3
    out.push({ id: 'env:remoteSttDrop', run: () => { listenSessions.filter((s) => s.opts.channel !== 'my').at(-1)?.fail(new Error('ws closed')) } })
    out.push({ id: 'env:mySttDrop', run: () => { listenSessions.filter((s) => s.opts.channel === 'my').at(-1)?.fail(new Error('ws closed')) } })
  }
  out.push({ id: `env:net=${netNow === 'ok' ? 'fail' : 'ok'}`, run: () => { netNow = netNow === 'ok' ? 'fail' : 'ok'; getCloudHealth().noteApiFailure() } })
  out.push({ id: 'time:nextTimer', run: async () => { await vi.advanceTimersToNextTimerAsync() } }) // P2
  out.push({ id: 'time:+25s(settle)', run: async () => { await vi.advanceTimersByTimeAsync(25_000) } })
  out.push({ id: 'time:+70s(deadline)', run: async () => { await vi.advanceTimersByTimeAsync(70_000) } })
  return out
}

// ---- コア機能の検査(文字が出るか) ------------------------------------------------------
interface TextProbe { attempted: boolean; remote: boolean; me: boolean; translated: boolean }

/**
 * 実際に STT の確定イベントを流し込み、発言ログに出るかを見る(製品の背骨。CORE-2: キャプチャ層は神聖)。
 * 状態を汚すので、記録済みの状態に対してだけ実行し、この instance は以後捨てる。
 */
async function probeText(): Promise<TextProbe> {
  const status = listen.getStatus()
  const live = listenSessions.filter((s) => s.close.mock.calls.length === 0)
  const remote = live.filter((s) => s.opts.channel !== 'my').at(-1)
  const me = live.filter((s) => s.opts.channel === 'my').at(-1)
  if (!status.listening || !remote) return { attempted: false, remote: false, me: false, translated: false }
  const id = `probe-${++probeSerial}`
  remote.emit({ utteranceId: `${id}-r`, text: 'hello there', isFinal: true, lang: 'en', startMs: 1_000, endMs: 2_000 })
  me?.emit({ utteranceId: `${id}-m`, text: 'こんにちは', isFinal: true, lang: 'ja', startMs: 3_000, endMs: 4_000 })
  await drain()
  await vi.advanceTimersByTimeAsync(1_500)
  await drain()
  const segments = listen.getTranscriptSegments()
  const remoteSegment = segments.find((s) => s.text.includes('hello there'))
  return {
    attempted: true,
    remote: Boolean(remoteSegment),
    me: segments.some((s) => s.text.includes('こんにちは')),
    translated: Boolean(remoteSegment && Object.values(remoteSegment.translations ?? {}).some((t) => String(t).length > 0))
  }
}

// ---- 状態キーと oracle ------------------------------------------------------------------
function facts(): Record<string, unknown> {
  const state = processingSnapshot()
  const status = listen.getStatus()
  return {
    kind: state.kind,
    entry: state.kind === 'local' ? state.entry.kind : null,
    reason: state.kind === 'boost_degraded' ? `${state.reason}/${state.recovery}` : null,
    stage: state.kind === 'boost_admitting' ? state.stage : null,
    meeting: 'meeting' in state ? state.meeting : null,
    listening: status.listening, sttReady: status.sttReady,
    lanes: listen.processingLaneSnapshot(), mode: getProcessingMode(), held: listen.providerEffectsHeld(),
    net: netNow, liveSessions: listenSessions.filter((s) => s.close.mock.calls.length === 0).length
  }
}
const keyOf = (): string => `${config.id}|${JSON.stringify(facts())}`

interface Finding { oracle: string; detail: string; path: string[] }

function check(path: string[], findings: Finding[], lastAction: string | null, probe: TextProbe): void {
  const state = processingSnapshot()
  const status = listen.getStatus()
  const f = facts()
  const push = (oracle: string, detail: string): void => { findings.push({ oracle, detail: `${detail} :: ${JSON.stringify(f)}`, path }) }
  const settledByTime = lastAction === 'time:+25s(settle)' || lastAction === 'time:+70s(deadline)'

  // --- コア機能(出力) ---
  if (probe.attempted && status.sttReady) {
    // C1: STT が ready なら、相手の確定発話は Boost の状態に関わらず発言ログに出る(CORE-1/CORE-2)
    if (!probe.remote) push('C1 no-transcript', 'sttReady なのに相手の確定発話が発言ログに出ない')
    // C2: 訳は provider-effects hold 中だけ保留してよい(S20-3)
    if (!probe.translated && !f.held) push('C2 no-translation', 'hold 中でないのに訳が出ない')
  }

  // --- 状態機械の不変条件 ---
  if (settledByTime && processingPresentation(state).boostBusy &&
    !(state.kind === 'boost_admitting' && state.stage === 'awaiting_confirmation')) {
    push('T1/T2 busy-outlived-settle', `${lastAction} 後も ${state.kind}(busy)`)
  }
  if (state.kind === 'boost_active' && (getProcessingMode() !== 'cloud' || !listen.cloudCoreReady())) {
    push('T3 active≠cloud-core', `mode=${getProcessingMode()} coreReady=${listen.cloudCoreReady()}`)
  }
  if (settledByTime && 'meeting' in state && state.meeting !== 'ending' && (state.meeting === 'active') !== status.listening) {
    push('T4 meeting-flag-mismatch', `facts.meeting=${state.meeting} listening=${status.listening}`)
  }
  if (settledByTime && listen.providerEffectsHeld() && state.kind !== 'boost_starting') push('T5 hold-outside-starting', `hold=true kind=${state.kind}`)
  if (state.kind === 'boost_degraded' && state.recovery === 'none' && state.reason !== 'account_blocked') push('T7 recovery=none', `reason=${state.reason}`)
  if (settledByTime && state.kind === 'local' && !status.listening && getProcessingMode() !== 'local') push('T8 idle-local≠provider-local', `mode=${getProcessingMode()}`)
}

interface Rec { key: string; kind: string; path: string[]; expanded: boolean; exit: boolean; transitions: Record<string, string> }
const isExit = (): boolean => processingSnapshot().kind === 'local' && !listen.getStatus().listening &&
  getProcessingMode() === 'local' && !listen.providerEffectsHeld()

async function replay(cfg: Config, path: string[]): Promise<void> {
  await fresh(cfg)
  for (const id of path) {
    const action = actions().find((a) => a.id === id)
    if (!action) throw new Error(`replay(${cfg.id}): ${id} unavailable`)
    await action.run()
    await drain()
  }
}

// ---- 背骨 -------------------------------------------------------------------------------
const SPINES: Array<{ id: string; path: string[]; kind: string }> = [
  { id: 'B1 端末内で会議を始めると文字が出る', path: ['cmd:start'], kind: 'local' },
  { id: 'B2 会議中にクラウドへ移行でき、移行後も文字が出る', path: ['cmd:start', 'cmd:cloud'], kind: 'boost_active' },
  { id: 'B3 待機中にクラウドを選び、会議を始めるとクラウドで文字が出る', path: ['cmd:cloud', 'cmd:start'], kind: 'boost_active' },
  { id: 'B4 クラウドから端末内へ戻しても文字が出る', path: ['cmd:start', 'cmd:cloud', 'cmd:local'], kind: 'local' },
  { id: 'B5 停止→再開しても文字が出る', path: ['cmd:start', 'cmd:stop', 'cmd:start'], kind: 'local' },
  { id: 'B6 クラウド中に相手 STT が落ちても復帰後に文字が出る', path: ['cmd:start', 'cmd:cloud', 'env:remoteSttDrop', 'time:+25s(settle)'], kind: 'boost_active' }
]

describe('コア機能の実行時探索(本物の listen + BoostRuntime + 調停器、fake provider、仮想時計)', () => {
  beforeAll(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    vi.stubGlobal('fetch', async () => { if (netNow === 'fail') throw new TypeError('fetch failed'); return { ok: true, status: 200 } })
  })
  afterAll(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

  it('背骨: 通訳のコア経路が到達し、実際に文字と訳が出る', async () => {
    const failures: string[] = []
    for (const spine of SPINES) {
      await replay(CONFIGS[0], spine.path)
      const kind = processingSnapshot().kind
      const probe = await probeText()
      if (kind !== spine.kind) failures.push(`${spine.id}: 到達状態が ${kind}(期待 ${spine.kind}) facts=${JSON.stringify(facts())}`)
      if (!probe.remote) failures.push(`${spine.id}: 相手の発話が発言ログに出ない facts=${JSON.stringify(facts())}`)
      if (!probe.me) failures.push(`${spine.id}: 自分の発話が発言ログに出ない facts=${JSON.stringify(facts())}`)
      if (!probe.translated) failures.push(`${spine.id}: 訳が出ない facts=${JSON.stringify(facts())}`)
    }
    expect(failures, failures.join('\n')).toEqual([])
  }, 300_000)

  it('深掘り: 背骨の終端を根に、command・事象・時間を列挙しても C1/C2 と T1〜T8 が崩れない', async () => {
    const extraDepth = Number(process.env.JIDO_EXPLORE_RUNTIME_DEPTH ?? 2)
    const maxStates = Number(process.env.JIDO_EXPLORE_RUNTIME_STATES ?? 4_000)
    const budgetMs = Number(process.env.JIDO_EXPLORE_RUNTIME_BUDGET_MS ?? 600_000)
    const configCount = process.env.JIDO_EXPLORE_RUNTIME_CONFIGS === 'all' ? CONFIGS.length : Number(process.env.JIDO_EXPLORE_RUNTIME_CONFIGS ?? 2)
    const configs = CONFIGS.slice(0, configCount)
    const startedAt = performance.now()
    const states = new Map<string, Rec>()
    const findings: Finding[] = []
    const seen = new Set<string>()
    let expansions = 0

    for (const cfg of configs) {
      const roots = [[] as string[], ...SPINES.map((s) => s.path)]
      const limit = Math.max(...roots.map((r) => r.length)) + extraDepth
      const queue: string[][] = roots.map((r) => [...r])
      while (queue.length > 0 && states.size < maxStates && performance.now() - startedAt < budgetMs) {
        const path = queue.shift()!
        if (path.length >= limit) continue
        try { await replay(cfg, path) } catch { continue } // この構成では成り立たない根(例: STT が起動しない構成の session 断)
        const baseKey = keyOf()
        if (!states.has(baseKey)) {
          states.set(baseKey, { key: baseKey, kind: processingSnapshot().kind, path, expanded: false, exit: isExit(), transitions: {} })
          check(path, findings, path.at(-1) ?? null, await probeText())
        }
        const base = states.get(baseKey)!
        if (base.expanded) continue
        for (const action of actions()) {
          expansions += 1
          try { await replay(cfg, path) } catch { continue }
          await action.run()
          await drain()
          const key = keyOf()
          base.transitions[action.id] = key
          const next = [...path, action.id]
          if (!states.has(key)) {
            states.set(key, { key, kind: processingSnapshot().kind, path: next, expanded: false, exit: isExit(), transitions: {} })
            const before = findings.length
            check(next, findings, action.id, await probeText())
            for (let i = before; i < findings.length; i += 1) {
              const sig = `${findings[i].oracle}|${findings[i].detail.split(' :: ')[0]}|${cfg.id}`
              if (seen.has(sig)) { findings.splice(i, 1); i -= 1 } else seen.add(sig)
            }
            queue.push(next)
          }
        }
        base.expanded = true
      }
    }

    // T6 出口: command と時間だけで「停止・local」へ戻れる(未展開の縁は楽観)
    const exits = new Set<string>()
    for (const s of states.values()) if (s.exit || !s.expanded) exits.add(s.key)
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
      `configs=${configs.length} states=${states.size} expanded=${[...states.values()].filter((s) => s.expanded).length} expansions=${expansions} elapsed=${((performance.now() - startedAt) / 1000).toFixed(1)}s`,
      `kinds=${[...kinds.entries()].map(([k, n]) => `${k}:${n}`).join(' ')}`,
      ...findings.map((f) => `- ${f.oracle}: ${f.detail.slice(0, 500)}\n    path: ${f.path.join(' → ') || '(root)'}`)
    ].join('\n')
    console.log(summary)
    expect(kinds.get('boost_active') ?? 0, '背骨の boost_active に到達しない(探索器か harness の欠陥)').toBeGreaterThan(0)
    expect(findings, summary).toEqual([])
  }, 900_000)
})
