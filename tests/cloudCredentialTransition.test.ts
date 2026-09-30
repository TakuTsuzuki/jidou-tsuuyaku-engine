import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/types'
import { CloudHealthMonitor } from '../src/main/cloudHealth'
import { mergeSettingsPatch } from '../src/main/settings'
import { selectApplicationForProcessingMode } from '../src/main/language/runtimeCatalog'
import { catalogFixture } from './fixtures/languageCatalog'
import {
  effectiveProcessingMode,
  localProcessing,
  processingPresentation
} from '../src/shared/processingState'
import {
  boostCanEnter,
  withBoostEntry
} from './helpers/legacyProcessingTransitions'

describe('APIキー保存後のクラウド切替', () => {
  afterEach(() => {
    delete process.env.OPENAI_API_KEY
    vi.unstubAllGlobals()
  })

  it('ローカル中にAPIキーを保存しても、日常利用の既定値は変えない', () => {
    const previous = { ...DEFAULT_SETTINGS, processingMode: 'local' as const, openaiApiKey: '' }

    expect(mergeSettingsPatch(previous, { openaiApiKey: 'sk-test' })).toMatchObject({
      openaiApiKey: 'sk-test',
      processingMode: 'local'
    })
    const state = withBoostEntry(localProcessing({ kind: 'checking' }), {
      kind: 'ready',
      proofRevision: 'provider:validated',
      checkedAt: '2026-09-04T00:00:00.000Z'
    })
    expect(effectiveProcessingMode(state)).toBe('local')
    expect(boostCanEnter(state)).toBe(true)
    expect(processingPresentation(state).boostDetail).toBe('この会議だけ高性能クラウドを利用')
  })

  it('同じ保存操作でローカルを明示した場合は、ユーザーの明示選択を上書きしない', () => {
    const previous = { ...DEFAULT_SETTINGS, processingMode: 'local' as const, openaiApiKey: '' }

    expect(
      mergeSettingsPatch(previous, { openaiApiKey: 'sk-test', processingMode: 'local' })
    ).toMatchObject({ openaiApiKey: 'sk-test', processingMode: 'local' })
  })

  it("直前のoffline判定をAPIキー保存後へ持ち越さず、Cloud entryを再評価可能にする", async () => {
    const fetch = vi.fn().mockRejectedValue(new Error('offline'))
    vi.stubGlobal('fetch', fetch)
    const monitor = new CloudHealthMonitor({
      okIntervalMs: 30_000,
      failBaseMs: 2_000,
      failMaxMs: 30_000
    })
    const states: boolean[] = []
    monitor.onChange((active) => states.push(active))
    monitor.start()
    await vi.waitFor(() => expect(states.at(-1)).toBe(false))

    process.env.OPENAI_API_KEY = 'sk-test'
    fetch.mockResolvedValue({ ok: true })
    monitor.refresh()

    await vi.waitFor(() => expect(states.at(-1)).toBe(true))
    expect(monitor.isActive()).toBe(true)
    const state = withBoostEntry(localProcessing({ kind: 'unavailable', reason: 'service_unavailable', retry: 'bounded' }), {
      kind: 'ready',
      proofRevision: 'cloud-health:refresh',
      checkedAt: '2026-09-04T00:00:00.000Z'
    })
    expect(effectiveProcessingMode(state)).toBe('local')
    expect(boostCanEnter(state)).toBe(true)
    monitor.stop()
  })

  it('クラウド専用の機能は、存在しないローカルlaneを要求せずStart可能にする', () => {
    const cloudOnly = {
      ...catalogFixture,
      capabilities: catalogFixture.capabilities.filter(
        (capability) => capability.mode !== 'simultaneous' || capability.path !== 'local'
      )
    }

    const selection = selectApplicationForProcessingMode(
      { myLanguage: 'ja', meetingLanguage: 'en' },
      'simultaneous',
      'cloud',
      'relay',
      cloudOnly
    )

    expect(selection.applications.local).toEqual({ kind: 'not_required' })
    expect(selection.applications.cloud).toMatchObject({ kind: 'required', path: 'relay' })
  })

  it('起動時とキー削除時は、クリックも通信もなしでAPI未設定を通知する', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const monitor = new CloudHealthMonitor()
    const entries: string[] = []
    monitor.onChange(() => entries.push(monitor.boostEntry().kind))
    monitor.start()
    expect(monitor.boostEntry()).toMatchObject({ kind: 'action_required', action: 'configure_provider' })
    expect(entries).toEqual(['action_required'])
    expect(fetch).not.toHaveBeenCalled()
    monitor.stop()
  })

  it('初回probeが失敗しても確認中から理由へ自動更新する', async () => {
    process.env.OPENAI_API_KEY = 'sk-test'
    let finish!: (value: { ok: boolean; status: number }) => void
    vi.stubGlobal('fetch', vi.fn(() => new Promise(resolve => { finish = resolve })))
    const monitor = new CloudHealthMonitor()
    const entries: unknown[] = []
    monitor.onChange(() => entries.push(monitor.boostEntry()))
    monitor.start()
    monitor.refresh()
    finish({ ok: false, status: 401 })
    await vi.waitFor(() => expect(entries.at(-1)).toMatchObject({
      kind: 'action_required', cause: 'credential_rejected'
    }))
    monitor.stop()
  })

  it('古いキーのprobeは保存後の判定を上書きせず、新しいキーを即時確認する', async () => {
    process.env.OPENAI_API_KEY = 'sk-old'
    let finishOld!: (value: { ok: boolean; status: number }) => void
    const fetch = vi.fn()
      .mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve }))
      .mockResolvedValue({ ok: true, status: 200 })
    vi.stubGlobal('fetch', fetch)
    const monitor = new CloudHealthMonitor()
    monitor.start()
    process.env.OPENAI_API_KEY = 'sk-new'
    monitor.refresh()
    await vi.waitFor(() => expect(monitor.boostEntry().kind).toBe('ready'))
    finishOld({ ok: false, status: 401 })
    await Promise.resolve()
    expect(monitor.boostEntry().kind).toBe('ready')
    expect(fetch).toHaveBeenCalledTimes(2)
    monitor.stop()
  })
  // AP-90: `checking` は presentation 上 boostBusy=true(クラウドボタン無効+待機カーソル)。
  // 入場判定がここで止まると、利用者には復帰操作が一つも残らない。
  it('未判定のcheckingはUI上busy(操作不能)であることを前提に、入場判定は必ず終端する', async () => {
    expect(processingPresentation(localProcessing({ kind: 'checking' })).boostBusy).toBe(true)

    process.env.OPENAI_API_KEY = 'sk-test'
    let finish!: (value: { ok: boolean; status: number }) => void
    vi.stubGlobal('fetch', vi.fn(() => new Promise(resolve => { finish = resolve })))
    const monitor = new CloudHealthMonitor()
    monitor.start()

    const resolved = monitor.resolveEntry()
    expect(monitor.boostEntry().kind).toBe('checking')
    finish({ ok: true, status: 200 })

    await expect(resolved).resolves.toMatchObject({ kind: 'ready' })
    monitor.stop()
  })

  // 2026-09-30 実機(simul-delivery): 判定の待ち中に refresh()(キーの読み直し)が probe を中断すると、
  // 中断された probe を待っていた resolveEntry が未判定の checking を返し、調停は押した Boost を捨てていた
  // (最終状態は entry=ready なのに端末内のまま、8回中2回)
  it('判定の待ち中に refresh で probe が中断されても、新しい probe の結果まで待って終端する', async () => {
    process.env.OPENAI_API_KEY = 'sk-test'
    const finishes: Array<(value: { ok: boolean; status: number }) => void> = []
    vi.stubGlobal('fetch', vi.fn(() => new Promise(resolve => { finishes.push(resolve) })))
    const monitor = new CloudHealthMonitor()
    monitor.start()

    const resolved = monitor.resolveEntry()
    monitor.refresh()
    finishes[0]({ ok: true, status: 200 })
    await vi.waitFor(() => expect(finishes).toHaveLength(2))
    finishes[1]({ ok: true, status: 200 })

    await expect(resolved).resolves.toMatchObject({ kind: 'ready' })
    monitor.stop()
  })

  it('監視ループが動いていなくても、入場判定はprobe結果まで到達する', async () => {
    process.env.OPENAI_API_KEY = 'sk-test'
    const fetch = vi.fn().mockResolvedValue({ ok: false, status: 401 })
    vi.stubGlobal('fetch', fetch)
    // start()前・stop()後(boot順序や終了直前)でも未判定のまま返さない
    const monitor = new CloudHealthMonitor()

    await expect(monitor.resolveEntry()).resolves.toMatchObject({
      kind: 'action_required', action: 'configure_provider', cause: 'credential_rejected'
    })
    expect(fetch).toHaveBeenCalledTimes(1)
    monitor.stop()
  })

  it('キー未設定の入場判定は通信せずAPIキー設定を求める', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const monitor = new CloudHealthMonitor()

    await expect(monitor.resolveEntry()).resolves.toMatchObject({
      kind: 'action_required', action: 'configure_provider'
    })
    expect(fetch).not.toHaveBeenCalled()
    monitor.stop()
  })
})
