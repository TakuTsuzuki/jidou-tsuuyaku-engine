/**
 * R15: 同じ操作列を旧 BillingRuntime(master、fixture 化済み)と新 reconciler に流し、状態列の差を分類する。
 * 差が出てよいのは「旧が誤りと記録した条件」または「設計で意図的に変えた意味」だけ(ALLOWED)。
 * fixture の生成: master の tests/scenario/boostLifecycle 相当の fake port で 60 seed × 10 手(2026-09-17)。
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AppStatus } from '@shared/types'
import { localProcessing, type CoreLaneSnapshot, type MeetingProcessingState } from '@shared/processingState'
import { runTrace, type TraceHarness, type TraceObservation, type TraceRun } from './boostTraceDriver'

const harness = vi.hoisted(() => ({
  userDataDir: '/tmp/jido-diff-userdata',
  mode: 'local' as 'local' | 'cloud',
  hydrate: null as null | ((options?: { retry?: boolean }) => Promise<void>)
}))
vi.mock('electron', () => ({
  app: { getPath: () => harness.userDataDir, isPackaged: false, getLocale: () => 'ja', on: () => undefined },
  dialog: { showErrorBox: vi.fn() },
  Notification: class { static isSupported(): boolean { return false } }
}))
vi.mock('../../src/main/settings', () => ({ loadSettings: () => ({ processingMode: 'local', uiLanguage: 'ja' }), saveSettings: () => undefined }))
vi.mock('../../src/main/pipeline/llm', () => ({
  getProcessingMode: () => harness.mode,
  setProcessingMode: (mode: 'local' | 'cloud') => { harness.mode = mode },
  configureManagedCloudLlmProvider: () => undefined
}))
vi.mock('@edition/main', () => ({
  EDITION: 'personal',
  createCommercialEdition: () => ({
    relay: null, managedLlm: null, install: () => undefined, setBillingEventSink: () => undefined,
    hydrateCredential: (options?: { retry?: boolean }) => harness.hydrate?.(options) ?? Promise.resolve(),
    replaceDirectProviderCredential: async () => undefined, recoverPurchase: async () => undefined, handleDeepLink: async () => undefined
  })
}))

import { setListen, setSpeak, setLanguageRuntime, setPrepareFeatureStart } from '../../src/main/runtime/compositionState'
import {
  bootCloudAuthority, bootCommercialEdition, bootProcessingStateOwner, meetingStartedForBoost,
  processingSnapshot, restoreDefaultProcessingMode, setMeetingProcessingMode
} from '../../src/main/runtime/BillingRuntime'
import { getCloudHealth } from '../../src/main/cloudHealth'
import { setOpenAiCredentialAccessBlocked, setStoredOpenAiApiKey } from '../../src/main/credentials'

const IDLE: CoreLaneSnapshot = { remoteStt: 'unavailable', myStt: 'unavailable', translation: 'local', minutes: 'unavailable' }
class FakeListen {
  status: AppStatus = { listening: false, processingState: localProcessing({ kind: 'checking' }) } as AppStatus
  /** 監査 2026-09-24(C2): 失敗は provider の張り直しで作る(本物の applyProcessingModeChange は投げず STT にも触れない) */
  providerRefreshFailures = 0
  sttReady = true
  getStatus(): AppStatus { return { ...this.status } }
  getLangs() { return { meetingLang: 'en', myLang: 'ja' } }
  setProcessingState(state: MeetingProcessingState): void { this.status = { ...this.status, processingState: state } }
  setBoostEntry(): void {}
  currentMeetingId(): string | null { return this.status.listening ? 'meeting-1' : null }
  announceMessage(): void {} logMeetingMeta(): void {}
  async refreshProviders(): Promise<void> { if (this.providerRefreshFailures > 0) { this.providerRefreshFailures -= 1; throw new Error('synthetic') } }
  async refreshMinutesProvider(): Promise<boolean> { return harness.mode === 'cloud' }
  async applyProcessingModeChange(): Promise<void> {}
  holdProviderEffectsUntilProcessingCommit(): void {} releaseProviderEffectsAfterProcessingCommit(): void {}
  processingLaneSnapshot(): CoreLaneSnapshot {
    if (!this.status.listening) return IDLE
    return { remoteStt: 'local', myStt: 'local', translation: 'local', minutes: harness.mode === 'cloud' ? 'cloud' : 'local' }
  }
  cloudCoreReady(): boolean { return this.status.listening && this.sttReady && harness.mode === 'cloud' }
}
const speak = { phaseNow: () => 'idle' as const, waitUntilIdle: async () => undefined, stopForLocalMode: async () => undefined, stopLive: async () => undefined, cancel: () => undefined, stopForMeetingEnd: async () => undefined }
let listen: FakeListen
let fetchOk = true
vi.stubGlobal('fetch', vi.fn(async () => { if (!fetchOk) throw new TypeError('fetch failed'); return { ok: true, status: 200 } }))
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 25))

beforeAll(() => {
  listen = new FakeListen()
  setListen(listen as never); setSpeak(speak as never); setLanguageRuntime(null); setPrepareFeatureStart(async () => true)
  setStoredOpenAiApiKey('sk-scenario')
  bootCommercialEdition({ processingMode: 'local' } as never)
})
beforeEach(() => { fetchOk = true; harness.mode = 'local' })
afterEach(() => { vi.clearAllTimers() })

const adapter: TraceHarness = {
  snapshot: () => processingSnapshot(),
  providerMode: () => harness.mode,
  listening: () => listen.status.listening,
  setCloud: async () => { await setMeetingProcessingMode('cloud') },
  setLocal: async () => { await setMeetingProcessingMode('local') },
  startMeeting: async () => { listen.status = { ...listen.status, listening: true }; await meetingStartedForBoost() },
  stopMeeting: async () => { listen.status = { ...listen.status, listening: false }; await restoreDefaultProcessingMode() },
  probe: async (ok) => { fetchOk = ok; getCloudHealth().noteApiFailure(); await vi.waitFor(() => expect(getCloudHealth().isActive()).toBe(ok)) },
  refresh: async () => { getCloudHealth().refresh(); await vi.waitFor(() => expect(getCloudHealth().isActive()).toBe(fetchOk)) },
  failNextRestart: () => { listen.providerRefreshFailures = 1 },
  settle: async () => { await settle(); await settle() }
}

/** 旧→新で許容する差(理由付き)。それ以外の差は失敗 */
const ALLOWED: Array<{ old: string; next: string; why: string }> = [
  // --- fixture の制約: 旧 harness は会議開始(startListen)の Boost 起動経路を模擬せず boost_ready のまま会議を走らせた。
  //     新側は meetingStartedForBoost で fresh 入場確認→provider→session→boost_active まで進む(root §8 MEETING_STARTED)。
  { old: 'boost_ready/free/local/-', next: 'boost_active/free/cloud/-', why: 'fixture: 旧 harness に会議開始時の起動経路が無い' },
  { old: 'boost_ready/free/local/-', next: 'boost_degraded/free/local/-', why: 'fixture: 同上。起動が走った結果 provider 失敗の縮退まで進む' },
  { old: 'local/free/local/boost_unavailable', next: 'boost_active/free/cloud/-', why: 'fixture: 注入した再起動失敗を旧は未消費のまま後の cloud で消費した(起動経路の差)' },
  // --- 設計で変えた意味(root Local/Boost 状態モデル §5/§7 に合わせた)
  { old: 'local/free/local/boost_unavailable', next: 'boost_degraded/free/local/-', why: '入場後の provider 失敗は boost_degraded(provider_unavailable) として理由を表示し、端末内 STT を再起動する。旧は例外で local 表示のまま STT が止まった' },
  { old: 'local/free/local/-', next: 'boost_degraded/free/local/-', why: '同上(旧は 2 回目の失敗を local のまま黙殺)' },
  { old: 'local/free/local/-', next: 'boost_leaving/free/local/processing_mode_transition_failed', why: '停止の後始末に失敗したら Local を名乗らず retry_required を保つ(root §7)。旧は local を公開していた' },
  { old: 'boost_ready/free/local/-', next: 'boost_leaving/free/local/-', why: 'retry_required 中の Boost 押下は後始末の完了を待つ(旧は新しい boost_ready を作った)' }
]

describe('R15 差分検査: 旧 BillingRuntime と新 reconciler', () => {
  it('同じ 60 操作列で状態列が一致する(許容差は理由付き一覧だけ)', async () => {
    const legacy = JSON.parse(readFileSync(join(process.cwd(), 'tests/fixtures/boost-legacy-traces.json'), 'utf8')) as TraceRun[]
    const diffs: string[] = []
    const summary = new Map<string, number>()
    for (const run of legacy) {
      fetchOk = true; harness.mode = 'local'
      listen.status = { listening: false, processingState: localProcessing({ kind: 'checking' }) } as AppStatus
      listen.providerRefreshFailures = 0; listen.sttReady = true
      setStoredOpenAiApiKey('sk-scenario'); setOpenAiCredentialAccessBlocked(false)
      bootProcessingStateOwner(); bootCloudAuthority()
      getCloudHealth().refresh()
      await vi.waitFor(() => expect(getCloudHealth().isActive()).toBe(true))
      await settle()
      const next = await runTrace(run.seed, run.steps.length, adapter)
      expect(next.steps).toEqual(run.steps)
      next.observations.forEach((observation: TraceObservation, index: number) => {
        const old = run.observations[index]!
        const same = old.kind === observation.kind && old.busy === observation.busy && old.mode === observation.mode && (old.error === null) === (observation.error === null)
        if (same) return
        const key = `${old.kind}/${old.busy ? 'busy' : 'free'}/${old.mode}/${old.error ?? '-'} → ${observation.kind}/${observation.busy ? 'busy' : 'free'}/${observation.mode}/${observation.error ?? '-'}`
        summary.set(key, (summary.get(key) ?? 0) + 1)
        if (!ALLOWED.some((rule) => key.startsWith(rule.old) && key.includes(`→ ${rule.next}`))) {
          diffs.push(`seed=${run.seed} step#${index + 1}(${run.steps.slice(0, index + 1).join('>')}): ${key}`)
        }
      })
    }
    console.log('差分の集計:', Object.fromEntries(summary))
    expect(diffs, diffs.slice(0, 15).join('\n')).toEqual([])
    // 許容差だけで説明できても、大半が一致していなければ「同じ機械」とは言えない
    const total = legacy.reduce((n, run) => n + run.observations.length, 0)
    const differing = [...summary.values()].reduce((n, v) => n + v, 0)
    expect(differing / total, `一致率 ${(1 - differing / total).toFixed(3)}`).toBeLessThan(0.15)
  }, 300_000)
})
