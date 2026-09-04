import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/types'
import { CloudHealthMonitor } from '../src/main/cloudHealth'
import { mergeSettingsPatch } from '../src/main/settings'
import { selectApplicationForProcessingMode } from '../src/main/language/runtimeCatalog'
import { catalogFixture } from './fixtures/languageCatalog'
import {
  boostCanEnter,
  effectiveProcessingMode,
  localProcessing,
  processingPresentation,
  withBoostEntry
} from '../src/shared/processingState'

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

  it('直前のoffline判定をAPIキー保存後へ持ち越さず、Boost entryを再評価可能にする', async () => {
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
})
