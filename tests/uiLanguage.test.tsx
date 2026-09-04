import { render, screen, waitFor } from '@testing-library/react'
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
