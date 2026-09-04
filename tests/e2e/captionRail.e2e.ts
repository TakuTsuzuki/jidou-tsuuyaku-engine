import { _electron as electron, expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const root = process.cwd()
const nodeBin = dirname(process.execPath)
const electronVite = [
  join(root, 'node_modules/.bin/electron-vite'),
  join(root, '../../node_modules/.bin/electron-vite')
].find(existsSync) ?? join(root, 'node_modules/.bin/electron-vite')

test('caption rail is an independent, resizable and non-activating meeting surface', async () => {
  test.setTimeout(120_000)
  execFileSync(electronVite, ['build'], {
    cwd: root,
    env: { ...process.env, PATH: `${nodeBin}:${process.env.PATH ?? ''}`, JIDO_EDITION: 'personal' },
    stdio: 'inherit'
  })
  const userData = mkdtempSync(join(tmpdir(), 'jido-caption-rail-'))
  const app = await electron.launch({
    args: [`--user-data-dir=${userData}`, join(root, 'out/main/index.js')],
    env: {
      ...process.env,
      PATH: `${nodeBin}:${process.env.PATH ?? ''}`,
      NODE_ENV: 'test',
      JIDO_EDITION: 'personal',
      JIDO_E2E: '1',
      JIDO_E2E_UI_LANGUAGE: 'ja',
      JIDO_E2E_UI_PARITY: '1',
      JIDO_PROCESSING_MODE: 'local'
    }
  })
  try {
    const main = await app.firstWindow()
    await expect(main.locator('.cockpit')).toBeVisible()
    const opened = await main.evaluate(async () => {
      try {
        if (typeof window.cockpit?.captionShow !== 'function') {
          return {
            ok: false as const,
            reason: `captionShow bridge missing (${Object.keys(window.cockpit ?? {}).sort().join(',')})`
          }
        }
        await window.cockpit.captionShow()
        return { ok: true as const }
      } catch (error) {
        return { ok: false as const, reason: error instanceof Error ? error.message : String(error) }
      }
    })
    expect(opened).toEqual({ ok: true })
    await expect.poll(() => app.windows().length).toBe(2)
    const caption = app.windows().find((window) => window !== main)
    expect(caption).toBeTruthy()
    if (!caption) throw new Error('caption window missing')
    await expect(caption.locator('[data-surface="caption-rail"]')).toBeVisible()
    expect(new URL(caption.url()).searchParams.get('surface')).toBe('caption')

    const nativeWindow = await app.browserWindow(caption)
    const facts = await nativeWindow.evaluate((window) => ({
      bounds: window.getBounds(),
      alwaysOnTop: window.isAlwaysOnTop(),
      focused: window.isFocused(),
      visible: window.isVisible(),
      minimizable: window.isMinimizable(),
      fullscreenable: window.isFullScreenable()
    }))
    expect(facts.bounds.width).toBe(420)
    expect(facts.bounds.height).toBe(520)
    expect(facts.alwaysOnTop).toBe(true)
    expect(facts.focused).toBe(false)
    expect(facts.visible).toBe(true)
    expect(facts.minimizable).toBe(false)
    expect(facts.fullscreenable).toBe(false)

    // Visual-only fixture. Data projection/broadcast behavior is covered by
    // captionRail.test.tsx and captionProjection.test.ts.
    await caption.locator('.caption-rail-history').evaluate((history) => {
      history.innerHTML = `
        <article class="caption-turn"><div class="caption-turn-meta">相手 1</div><p class="caption-turn-primary">次の金曜日までに、最終案を共有します。</p><p class="caption-turn-original">We will share the final proposal by next Friday.</p></article>
        <article class="caption-turn"><div class="caption-turn-meta">相手 1</div><p class="caption-turn-primary">費用と導入日程も一緒に確認しましょう。</p><p class="caption-turn-original">Let’s review the cost and rollout schedule as well.</p></article>`
    })
    const output = join(root, 'test-results/ui-ux/caption-rail')
    mkdirSync(output, { recursive: true })
    for (const colorScheme of ['dark', 'light'] as const) {
      await caption.emulateMedia({ colorScheme, reducedMotion: 'reduce' })
      await caption.screenshot({ path: join(output, `caption-rail-${colorScheme}-420x520.png`) })
    }
    await nativeWindow.evaluate((window) => window.setSize(360, 720))
    await caption.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
    await expect(caption.locator('.caption-turn-primary').last()).toBeVisible()
    await caption.screenshot({ path: join(output, 'caption-rail-dark-360x720.png') })

    await caption.getByRole('button', { name: '字幕ウィンドウを閉じる' }).click()
    await expect.poll(() => nativeWindow.evaluate((window) => window.isVisible())).toBe(false)
    await main.close()
    expect(await app.evaluate(({ app }) => app.isReady())).toBe(true)
    await app.evaluate(({ app }) => app.emit('activate'))
    await expect.poll(() => app.windows().filter((window) => !window.url().includes('surface=caption')).length).toBe(1)
  } finally {
    await app.close()
  }
})
