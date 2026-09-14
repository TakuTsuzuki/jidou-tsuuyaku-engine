import { UI_LANGUAGES, UI_MESSAGES, uiText } from '@shared/uiLanguage'
import { operationalNoticeText } from '@shared/uiMessages'
import { localMeetingRetentionDisclosure } from '@shared/retention'
import { IPC } from '@shared/ipc'
import { historyGroupText, historyTimeLabel, historyTitle } from '@shared/history'
import { act, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { DEFAULT_SETTINGS } from '@shared/types'
import {
  UiLanguageProvider,
  resolveUiLanguage,
  useUiLanguage
} from '../src/renderer/src/language/UiLanguageProvider'

function Probe(): React.JSX.Element {
  const ui = useUiLanguage()
  return <output>{ui.ready ? ui.text('日本語', 'English') : 'loading'}</output>
}

describe('app display language', () => {
  afterEach(() => {
    delete window.cockpit
    document.documentElement.lang = ''
    document.documentElement.dir = ''
  })

  it('uses the OS language only for the system preference and otherwise respects the explicit choice', () => {
    expect(resolveUiLanguage('system', 'ja-JP')).toBe('ja')
    expect(resolveUiLanguage('system', 'en-US')).toBe('en')
    expect(resolveUiLanguage('system', 'ar-SA')).toBe('en')
    expect(resolveUiLanguage('ja', 'en-US')).toBe('ja')
    expect(resolveUiLanguage('en', 'ja-JP')).toBe('en')
  })

  it.each([['zh-CN', 'zh-Hans'], ['ko-KR', 'ko'], ['es-MX', 'es'], ['fr-CA', 'fr'], ['de-AT', 'de'], ['pt-PT', 'pt-BR'], ['hi-IN', 'en'], ['id-ID', 'en'], ['vi-VN', 'en'], ['ru-RU', 'en'], ['zh-TW', 'en'], ['', 'en']])('resolves the supported UI locale %s without changing speech languages', (system, expected) => {
    expect(resolveUiLanguage('system', system)).toBe(expected)
  })

  it('hydrates English app chrome without changing any meeting-language preference', async () => {
    const getSettings = vi.fn().mockResolvedValue({
      ...DEFAULT_SETTINGS,
      uiLanguage: 'en',
      hasOpenaiKey: false
    })
    window.cockpit = { getSettings } as never

    render(<UiLanguageProvider><Probe /></UiLanguageProvider>)

    await waitFor(() => expect(screen.getByText('English')).toBeVisible())
    expect(document.documentElement.lang).toBe('en')
    expect(document.documentElement.dir).toBe('ltr')
    expect(getSettings).toHaveBeenCalledTimes(1)
    expect(window.cockpit).not.toHaveProperty('setLanguagePreferences')
  })
})


describe('R26: twelve complete UI catalogs', () => {
  const tokens = (value: string): string[] => [...new Set(value.match(/\{\w+\}/g) ?? [])].sort()
  it('keeps the same translated message and placeholder set in every added locale', () => {
    const expected = Object.keys(UI_MESSAGES.es).sort()
    for (const [language, messages] of Object.entries(UI_MESSAGES)) {
      expect(Object.keys(messages).sort(), language).toEqual(expected)
      for (const [key, value] of Object.entries(messages)) {
        expect(value.trim(), `${language}: ${key}`).not.toBe('')
        expect(tokens(value), `${language}: ${key}`).toEqual(tokens(key))
      }
    }
  })

  it.each(UI_LANGUAGES)('%s inserts values after translation and preserves operational and retention meanings', language => {
    const minutes = uiText(language, '残り約{0}分', 'About {0} min left', { 0: 17 })
    expect(minutes).toContain('17')
    expect(minutes).not.toContain('{0}')
    const started = new Date(2026, 8, 10, 12, 20)
    expect(historyTitle('Owner-written title', started, language)).toBe('Owner-written title')
    const fallbackTitle = historyTitle('', started, language)
    expect(fallbackTitle).toContain(historyTimeLabel(started.getTime(), language))
    if (language !== 'ja') {
      expect(historyGroupText('今日', language)).not.toBe('今日')
      expect(fallbackTitle).not.toContain('の会議')
    }
    const retention = localMeetingRetentionDisclosure(language)
    expect(retention).toContain('8GB')
    if (language !== 'en' && language !== 'ja') {
      expect(minutes).not.toBe('About 17 min left')
      expect(retention).not.toMatch(/^Audio recordings/)
      expect(operationalNoticeText('recording-write-failed', language)).not.toMatch(/^Audio recording stopped/)
    }
  })

  it('rejects deferred UI languages through preference IPC without changing meeting settings', async () => {
    let listener: ((value: unknown) => void) | undefined
    const getSettings = vi.fn().mockResolvedValue({ ...DEFAULT_SETTINGS, uiLanguage: 'en', hasOpenaiKey: false })
    window.cockpit = { getSettings, on: vi.fn((channel, callback) => {
      if (channel === IPC.M2R.UI_LANGUAGE_CHANGED) listener = callback
      return () => undefined
    }) } as never
    render(<UiLanguageProvider><Probe /></UiLanguageProvider>)
    await waitFor(() => expect(document.documentElement.lang).toBe('en'))
    act(() => listener?.('ar'))
    await waitFor(() => expect(document.documentElement.dir).toBe('ltr'))
    expect(document.documentElement.lang).toBe('en')
    act(() => listener?.('invalid-locale'))
    expect(document.documentElement.lang).toBe('en')
    expect(window.cockpit).not.toHaveProperty('setLanguagePreferences')
  })
})
