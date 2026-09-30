/**
 * AP-103 / S66-10 実画面検証(Electron 実物、Personal)。
 * 自分=ja/相手=ja の実地設定で:
 *   1. 会議開始 → Boost ON → 同時通訳スイッチは無効、注釈「相手の言語と自分の言語が同じ…」と「相手の言語を選ぶ」が見える
 *   2. 「相手の言語を選ぶ」で相手言語 select にフォーカスが移る
 *   3. 相手言語を en にするとスイッチが押せる(注釈は消える)
 *   4.(情報のみ)押す。模擬 provider では cloud session が確立しないので、押下後の失敗表示は単体テストが担保
 * 言語の組み合わせを総当たりしない。Boost 到達性 probe は localhost stub。
 */
import { createServer } from 'node:http'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect } from '@playwright/test'
import { _electron as electron, type ElectronApplication } from 'playwright'
import { catalogFixture } from '../../tests/fixtures/languageCatalog'

const root = resolve(__dirname, '../..')
const artifacts = join(root, 'test-results/simultaneous-guard')
const userData = mkdtempSync(join(tmpdir(), 'jido-simul-guard-'))
const directCatalog = {
  ...catalogFixture,
  capabilities: catalogFixture.capabilities.map((capability) =>
    capability.path === 'relay' ? { ...capability, id: capability.id.replace(/:relay$/u, ':direct'), path: 'direct' as const } : capability
  )
}
let app: ElectronApplication | null = null
type Page = Awaited<ReturnType<ElectronApplication['firstWindow']>>
/** AP-107: 理由文の出入りで動いてはいけない固定操作の位置(x/y)とヘッダーの高さ */
const FIXED_CONTROLS = ['.listen-toggle', '.performance-toggle', '.simultaneous-toggle', '.language-header-controls'] as const
/** 標準(両パネル表示=compact grid)と、両パネル非表示(main-region>1120px=flex)の2配置で測る */
async function fixedControlBoxes(page: Page, tag: string): Promise<Record<string, string>> {
  const boxes: Record<string, string> = {}
  for (const layout of ['panels', 'no-panels'] as const) {
    if (layout === 'no-panels') {
      await page.getByTitle('サイドバーを非表示').click()
      await page.getByTitle('議事録パネルを非表示').click()
    }
    await page.waitForTimeout(400)
    await page.screenshot({ path: join(artifacts, `header-${tag}-${layout}.png`), clip: { x: 0, y: 0, width: 1280, height: 200 } })
    const header = await page.locator('header.headerbar').boundingBox()
    boxes[`${layout}:header-height`] = String(Math.round(header?.height ?? -1))
    boxes[`${layout}:main-region`] = String(await page.evaluate(() => document.querySelector('.main-region')?.clientWidth ?? 0))
    for (const selector of FIXED_CONTROLS) {
      const box = await page.locator(`header.headerbar ${selector}`).first().boundingBox()
      boxes[`${layout}:${selector}`] = box ? `${Math.round(box.x)},${Math.round(box.y)}` : 'missing'
    }
    if (layout === 'no-panels') {
      await page.getByTitle('サイドバーを表示').click()
      await page.getByTitle('議事録パネルを表示').click()
      await page.waitForTimeout(400)
    }
  }
  return boxes
}

async function main(): Promise<void> {
  mkdirSync(artifacts, { recursive: true })
  if (!process.argv.includes('--no-build')) {
    execFileSync(join(root, 'node_modules/.bin/electron-vite'), ['build'], { cwd: root, env: { ...process.env, JIDO_EDITION: 'personal' }, stdio: 'inherit' })
  }
  // 実地の設定そのもの: 自分=ja、相手=ja
  writeFileSync(join(userData, 'language-preferences-v2.json'), JSON.stringify({
    schemaVersion: 2, revision: 1, selfLanguage: 'ja', selfLanguageSource: 'user', otherLanguage: 'ja', v1MtimeAtMigration: null
  }))
  const stub = createServer((request, response) => {
    request.resume()
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end('{"data":[]}')
  })
  await new Promise<void>((ready) => stub.listen(0, '127.0.0.1', ready))
  const address = stub.address()
  if (!address || typeof address === 'string') throw new Error('stub did not bind')
  const results: Record<string, unknown> = {}
  try {
    app = await electron.launch({
      cwd: userData,
      args: [`--user-data-dir=${userData}`, '--lang=ja-JP', join(root, 'out/main/index.js')],
      env: {
        ...process.env, NODE_ENV: 'test', JIDO_E2E: '1', JIDO_EDITION: 'personal', JIDO_E2E_MIC: 'off',
        JIDO_E2E_LANGUAGE_LOCALE: 'ja-JP', JIDO_E2E_UI_LANGUAGE: 'ja', OPENAI_API_KEY: 'sk-e2e-simul-guard-never-sent',
        OPENAI_BASE_URL: `http://127.0.0.1:${address.port}/v1`,
        JIDO_E2E_CLOUD_HEALTH_URL: `http://127.0.0.1:${address.port}/v1/models`,
        JIDO_STT_ENGINE: 'localWhisper', JIDO_LANGUAGE_FIXTURE: JSON.stringify(directCatalog)
      }
    })
    const page = await app.firstWindow({ timeout: 30_000 })
    await page.locator('header.headerbar').waitFor({ timeout: 30_000 })
    const other = page.locator('#header-other-language')
    await page.screenshot({ path: join(artifacts, '0-launch.png') })
    await expect(other).toHaveValue('ja')

    // 1. 会議開始 → Boost ON
    await page.getByRole('button', { name: '● 開始', exact: true }).click()
    await page.getByRole('button', { name: '■ 停止', exact: true }).waitFor({ timeout: 20_000 })
    const cloud = page.locator('header.headerbar .performance-toggle')
    await expect(cloud).toBeEnabled({ timeout: 30_000 })
    await cloud.click()
    // 会議単位の確認シート(S61)。実地と同じく「この会議で使う」で入場する
    await page.getByRole('dialog').getByRole('button', { name: 'この会議で使う', exact: true }).click({ timeout: 15_000 })
    await expect(cloud).toHaveAttribute('aria-pressed', 'true', { timeout: 40_000 })
    const toggle = page.getByRole('switch', { name: '同時通訳' })
    await expect(toggle).toBeVisible({ timeout: 20_000 })
    await expect(toggle).toBeDisabled({ timeout: 10_000 })
    const note = page.locator('.simultaneous-guard')
    await expect(note).toBeVisible()
    await expect(note).toContainText('相手の言語と自分の言語が同じ')
    await page.screenshot({ path: join(artifacts, '1-same-language-disabled.png') })
    const withNote = await fixedControlBoxes(page, 'with-note')
    results.step1 = { disabled: await toggle.isDisabled(), note: await note.textContent() }

    // 2. 「相手の言語を選ぶ」→ 相手言語 select へフォーカス
    await note.getByRole('button', { name: '相手の言語を選ぶ' }).click()
    await page.keyboard.press('Escape') // showPicker を閉じる(開いていれば)
    const focused = await page.evaluate(() => document.activeElement?.id ?? null)
    expect(focused).toBe('header-other-language')
    results.step2 = { focused }

    // 3. 相手言語 en → 押せる、注釈は消える
    await other.selectOption('en')
    await expect(toggle).toBeEnabled({ timeout: 15_000 })
    await expect(note).toHaveCount(0, { timeout: 10_000 })
    await page.screenshot({ path: join(artifacts, '3-other-en-enabled.png') })
    // AP-107: 注釈の有無で開始/停止・クラウド・同時通訳・言語の位置が変わらない(標準幅のcompact gridと広幅のflex)
    const withoutNote = await fixedControlBoxes(page, 'without-note')
    expect(withoutNote).toEqual(withNote)
    results.step3 = { enabled: await toggle.isEnabled(), fixedControls: withoutNote }

    // 4.(情報のみ)押す。模擬 provider では cloud session 自体が確立しない(Boost が接続待ちへ戻る)ため、
    //    押下後の失敗理由の表示は単体テスト(processingState / meetingProcessingMode / wiring)で担保する
    await toggle.click()
    await page.waitForTimeout(3_000)
    await page.screenshot({ path: join(artifacts, '4-after-press.png') })
    // 模擬 provider では接続が切れて止まる(約8秒)。止まった理由の注釈が出るまで待って記録する(AP-133)
    await note.waitFor({ timeout: 15_000 }).catch(() => undefined)
    results.step4 = {
      informational: true,
      header: (await page.locator('header.headerbar').innerText()).split('\n').slice(0, 6),
      note: await note.textContent().catch(() => null)
    }

    await page.getByRole('button', { name: '■ 停止', exact: true }).click()
    await page.getByRole('button', { name: /^● (開始|再開)$/u }).waitFor({ timeout: 20_000 })
    console.log(JSON.stringify({ ok: true, ...results, artifacts }, null, 2))
  } finally {
    await app?.close().catch(() => undefined)
    stub.close()
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1 })
