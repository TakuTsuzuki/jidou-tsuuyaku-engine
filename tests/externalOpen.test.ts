/**
 * S37-5 の実行系: アプリの外を開く操作は 1 箇所に集め、E2E 実行では**開かない**。
 * 自動 UI 探索は「押せるものを全部押す」ので、素通しだと利用者の既定ブラウザ・Finder・
 * システム設定が勝手に開く(2026-09-17 の探索で法務文書が実際に開いた)。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({ openExternal: vi.fn(async () => undefined), openPath: vi.fn(async () => '') }))
vi.mock('electron', () => ({ shell: { openExternal: electron.openExternal, openPath: electron.openPath } }))

import { openExternalUrl, openLocalPath, suppressedExternalOpens } from '../src/main/externalOpen'

describe('外部オープンの実行系', () => {
  const original = process.env.JIDO_E2E
  beforeEach(() => { electron.openExternal.mockClear(); electron.openPath.mockClear() })
  afterEach(() => { if (original === undefined) delete process.env.JIDO_E2E; else process.env.JIDO_E2E = original })

  it('通常起動では実際に開く', async () => {
    delete process.env.JIDO_E2E
    await openExternalUrl('https://example.invalid/terms')
    await openLocalPath('/tmp/terms.html')
    expect(electron.openExternal).toHaveBeenCalledWith('https://example.invalid/terms')
    expect(electron.openPath).toHaveBeenCalledWith('/tmp/terms.html')
  })

  it('E2E 実行では開かず、抑止した行き先を記録する', async () => {
    process.env.JIDO_E2E = '1'
    const before = suppressedExternalOpens().length
    await openExternalUrl('https://example.invalid/privacy')
    expect(await openLocalPath('/tmp/privacy.html')).toBe('')
    expect(electron.openExternal, 'E2E で既定ブラウザが開いた').not.toHaveBeenCalled()
    expect(electron.openPath, 'E2E で Finder が開いた').not.toHaveBeenCalled()
    expect(suppressedExternalOpens().slice(before).map((entry) => entry.target))
      .toEqual(['https://example.invalid/privacy', '/tmp/privacy.html'])
  })
})
