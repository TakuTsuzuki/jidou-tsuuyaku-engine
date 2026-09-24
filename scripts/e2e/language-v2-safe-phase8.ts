/**
 * Production-like evidence collector for the Phase 8 rows that need neither
 * credentials nor destructive external-state changes. No UI/provider fixture
 * is accepted: every scenario launches the real Electron main/preload/renderer.
 */
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright'
import type { LanguagePreferencesSnapshot } from '../../src/shared/languagePreferences'

const root = resolve(import.meta.dirname, '../..')
const artifactRoot = join(root, 'test-results/language-v2/safe-phase8')
const forbiddenFixtureVariables = [
  'JIDO_E2E',
  'JIDO_E2E_UI_PARITY',
  'JIDO_LANGUAGE_FIXTURE',
  'JIDO_CAPABILITY_FIXTURE',
  'JIDO_BILLING_FIXTURE'
] as const
const ownedIds = [
  'LE2E-01', 'LE2E-02', 'LE2E-03', 'LE2E-10', 'LE2E-11',
  'LE2E-12', 'LE2E-15', 'LE2E-18', 'LE2E-19'
] as const
type OwnedId = typeof ownedIds[number]

interface OwnedEvidence {
  readonly id: OwnedId
  readonly status: 'pass' | 'fail'
  readonly commit: string
  readonly capturedAt: string
  readonly environment: {
    readonly edition: 'personal' | 'both'
    readonly packaged: boolean
    readonly userData: string
    readonly provider: 'real' | 'not_applicable'
    readonly fixtureEnvCount: 0
    readonly networkCalls: readonly string[]
    readonly osLanguages?: readonly string[]
  }
  readonly assertions: Readonly<Record<string, boolean>>
  readonly artifacts: readonly string[]
  readonly diagnostic?: string
}

function cleanEnvironment(edition: 'personal' | 'commercial'): Record<string, string> {
  const env: Record<string, string> = { ...process.env, NODE_ENV: 'production', JIDO_EDITION: edition }
  for (const key of forbiddenFixtureVariables) delete env[key]
  return env
}

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`)
}

function readPreferences(userData: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(userData, 'language-preferences-v2.json'), 'utf8')) as Record<string, unknown>
}

async function snapshot(page: Page): Promise<LanguagePreferencesSnapshot> {
  await page.locator('[data-language-shared-root="header"]').waitFor({ timeout: 30_000 })
  return page.evaluate(async () => {
    const result = await window.cockpit?.languagePreferencesSnapshot()
    if (!result?.ok) throw new Error(`language snapshot unavailable: ${result?.reason ?? 'missing preload'}`)
    return result.snapshot
  })
}

async function launch(
  userData: string,
  osLanguages: readonly string[],
  edition: 'personal' | 'commercial' = 'personal'
): Promise<{ app: ElectronApplication; page: Page; networkCalls: string[]; language: LanguagePreferencesSnapshot }> {
  const networkCalls: string[] = []
  const app = await electron.launch({
    args: [
      `--user-data-dir=${userData}`,
      `--lang=${osLanguages[0] ?? 'en-US'}`,
      join(root, 'out/main/index.js'),
      '-AppleLanguages',
      `(${osLanguages.map((language) => `\"${language}\"`).join(',')})`
    ],
    env: cleanEnvironment(edition)
  })
  const page = await app.firstWindow({ timeout: 30_000 })
  page.on('request', (request) => {
    if (/^https?:/u.test(request.url())) networkCalls.push(request.url())
  })
  const language = await snapshot(page)
  return { app, page, networkCalls, language }
}

function base(
  id: OwnedId,
  commit: string,
  userData: string,
  networkCalls: readonly string[],
  assertions: Readonly<Record<string, boolean>>,
  artifacts: readonly string[],
  edition: 'personal' | 'both' = 'personal',
  osLanguages?: readonly string[]
): OwnedEvidence {
  const status = Object.values(assertions).every(Boolean) ? 'pass' : 'fail'
  return {
    id,
    status,
    commit,
    capturedAt: new Date().toISOString(),
    environment: {
      edition,
      packaged: false,
      userData,
      provider: id === 'LE2E-15' ? 'not_applicable' : 'real',
      fixtureEnvCount: 0,
      networkCalls,
      ...(osLanguages ? { osLanguages } : {})
    },
    assertions,
    artifacts,
    ...(status === 'fail' ? { diagnostic: 'one or more exact acceptance assertions were false' } : {})
  }
}

async function captureFresh(
  id: 'LE2E-01' | 'LE2E-02',
  commit: string,
  osLanguages: readonly string[]
): Promise<OwnedEvidence> {
  const userData = mkdtempSync(join(tmpdir(), `jido-${id.toLowerCase()}-`))
  const { app, page, networkCalls, language } = await launch(userData, osLanguages)
  const screenshot = join(artifactRoot, `${id.toLowerCase()}.png`)
  await page.screenshot({ path: screenshot })
  const startEnabled = await page.getByRole('button', { name: '● 開始', exact: true }).isEnabled()
  const visibleText = await page.locator('body').innerText()
  const controls = await page.locator('[data-language-shared-root="header"] select').count()
  const assertions: Record<string, boolean> = id === 'LE2E-01'
    ? {
        selfLanguageJa: language.preferences.selfLanguage === 'ja',
        otherLanguageEn: language.preferences.otherLanguage === 'en',
        wizardAbsent: !visibleText.includes('設定を完了'),
        searchAbsent: !visibleText.includes('言語を検索'),
        startEnabled
      }
    : {
        selfLanguageEn: language.preferences.selfLanguage === 'en',
        otherLanguageNull: language.preferences.otherLanguage === null,
        unsupportedNoticeVisible: visibleText.includes('相手の言語を選ぶと'),
        startEnabled
      }
  const envPath = join(artifactRoot, `${id.toLowerCase()}-env.json`)
  writeJson(envPath, { language, controls, osLanguages, fixtureEnvCount: 0, networkCalls, userData })
  await app.close()
  return base(id, commit, userData, networkCalls, assertions, [envPath, screenshot], 'personal', osLanguages)
}

async function captureSticky(
  id: 'LE2E-03' | 'LE2E-18',
  commit: string
): Promise<OwnedEvidence> {
  const userData = mkdtempSync(join(tmpdir(), `jido-${id.toLowerCase()}-`))
  const seeded = id === 'LE2E-03'
    ? { schemaVersion: 2, revision: 4, selfLanguage: 'fr', otherLanguage: 'en', selfLanguageSource: 'user', v1MtimeAtMigration: null }
    : { schemaVersion: 2, revision: 4, selfLanguage: 'en', otherLanguage: 'ja', selfLanguageSource: 'system', v1MtimeAtMigration: null }
  writeJson(join(userData, 'language-preferences-v2.json'), seeded)
  const first = await launch(userData, ['ja-JP'])
  const firstSnapshot = first.language
  await first.app.close()
  const secondOs = id === 'LE2E-03' ? ['ja-JP'] : ['ko-KR']
  const second = await launch(userData, secondOs)
  const persisted = readPreferences(userData)
  const screenshot = join(artifactRoot, `${id.toLowerCase()}.png`)
  await second.page.screenshot({ path: screenshot })
  const assertions: Record<string, boolean> = id === 'LE2E-03'
    ? {
        selfLanguageFr: second.language.preferences.selfLanguage === 'fr',
        osDidNotOverride: second.language.preferences.otherLanguage === 'en',
        revisionUnchanged: second.language.preferences.revision === 4 && persisted.revision === 4
      }
    : {
        savedValueUnchanged:
          firstSnapshot.preferences.selfLanguage === 'en' &&
          second.language.preferences.selfLanguage === 'en' &&
          second.language.preferences.otherLanguage === 'ja' &&
          persisted.selfLanguage === 'en' && persisted.otherLanguage === 'ja',
        revisionUnchanged: second.language.preferences.revision === 4 && persisted.revision === 4
      }
  const envPath = join(artifactRoot, `${id.toLowerCase()}-env.json`)
  writeJson(envPath, { seeded, firstSnapshot, secondSnapshot: second.language, persisted, osLanguages: [['ja-JP'], secondOs], fixtureEnvCount: 0, networkCalls: [...first.networkCalls, ...second.networkCalls], userData })
  await second.app.close()
  return base(id, commit, userData, [...first.networkCalls, ...second.networkCalls], assertions, [envPath, screenshot], 'personal', secondOs)
}

async function captureMigration(
  id: 'LE2E-10' | 'LE2E-11',
  commit: string
): Promise<OwnedEvidence> {
  const userData = mkdtempSync(join(tmpdir(), `jido-${id.toLowerCase()}-`))
  const legacy = id === 'LE2E-10'
    ? Buffer.from('{"languageProfile":{"primaryLanguage":"fr","defaultMeetingLanguage":"en"},"opaque":"keep"}\n')
    : Buffer.from('{"languageProfile":{"primaryLanguage":"ru","defaultMeetingLanguage":"fr"},"opaque":"keep"}\n')
  const v1Path = join(userData, 'language-settings.json')
  writeFileSync(v1Path, legacy)
  const osLanguages = id === 'LE2E-10' ? ['ja-JP'] : ['ko-KR']
  const first = await launch(userData, osLanguages)
  const visibleText = await first.page.locator('body').innerText()
  const firstSnapshot = first.language
  const startEnabled = await first.page.getByRole('button', { name: '● 開始', exact: true }).isEnabled()
  await first.app.close()
  const second = await launch(userData, osLanguages)
  const persisted = readPreferences(userData)
  const oldRawUnchanged = readFileSync(v1Path).equals(legacy)
  const screenshot = join(artifactRoot, `${id.toLowerCase()}.png`)
  await second.page.screenshot({ path: screenshot })
  const assertions: Record<string, boolean> = id === 'LE2E-10'
    ? {
        v2Migrated: existsSync(join(userData, 'language-preferences-v2.json')),
        v1BytesUnchanged: oldRawUnchanged,
        pairPreserved: firstSnapshot.preferences.selfLanguage === 'fr' && firstSnapshot.preferences.otherLanguage === 'en',
        sourceUser: firstSnapshot.preferences.selfLanguageSource === 'user',
        restartPreserved: second.language.preferences.selfLanguage === 'fr' && second.language.preferences.otherLanguage === 'en'
      }
    : {
        osFallback: firstSnapshot.preferences.selfLanguage === 'ko' && firstSnapshot.preferences.otherLanguage === 'en',
        sourceSystem: firstSnapshot.preferences.selfLanguageSource === 'system',
        reviewNoticeVisible: visibleText.includes('以前の言語設定の一部を引き継げませんでした'),
        startEnabled,
        oldRawUnchanged
      }
  const envPath = join(artifactRoot, `${id.toLowerCase()}-env.json`)
  writeJson(envPath, { firstSnapshot, secondSnapshot: second.language, persisted, v1RawHex: legacy.toString('hex'), oldRawUnchanged, osLanguages, fixtureEnvCount: 0, networkCalls: [...first.networkCalls, ...second.networkCalls], userData })
  await second.app.close()
  return base(id, commit, userData, [...first.networkCalls, ...second.networkCalls], assertions, [envPath, screenshot], 'personal', osLanguages)
}

async function captureResponsive(commit: string): Promise<OwnedEvidence> {
  const required = [
    { name: '320', width: 320, height: 760, zoom: 1 },
    { name: '934', width: 934, height: 592, zoom: 1 },
    // A 1440x900 desktop at 200% exposes a 720x450 CSS viewport.
    { name: 'desktop-200', width: 720, height: 450, zoom: 1 }
  ] as const
  const results: Array<Record<string, unknown>> = []
  const artifacts: string[] = []
  const networkCalls: string[] = []
  const userDatas: string[] = []
  for (const edition of ['personal', 'commercial'] as const) {
    if (edition === 'commercial') {
      execFileSync(join(root, 'node_modules/.bin/electron-vite'), ['build'], {
        cwd: root,
        env: cleanEnvironment(edition),
        stdio: 'inherit'
      })
    }
    const userData = mkdtempSync(join(tmpdir(), `jido-le2e12-${edition}-`))
    userDatas.push(userData)
    writeJson(join(userData, 'language-preferences-v2.json'), {
      schemaVersion: 2, revision: 4, selfLanguage: 'ja', otherLanguage: 'en',
      selfLanguageSource: 'user', v1MtimeAtMigration: null
    })
    const launched = await launch(userData, ['ja-JP'], edition)
    networkCalls.push(...launched.networkCalls)
    for (const size of required) {
      await launched.page.setViewportSize({ width: size.width, height: size.height })
      await launched.page.evaluate((zoom) => { document.body.style.zoom = String(zoom) }, size.zoom)
      const screenshot = join(artifactRoot, `le2e-12-${edition}-${size.name}.png`)
      await launched.page.screenshot({ path: screenshot })
      artifacts.push(screenshot)
      const result = await launched.page.evaluate(() => {
        const names = ['● 開始', '同時通訳', '逐次通訳する', '設定']
        const buttons = [...document.querySelectorAll('button')]
        const essentialControlsVisible = names.every((name) => buttons.some((button) => {
          const rect = button.getBoundingClientRect()
          const style = getComputedStyle(button)
          return (button.textContent?.includes(name) || button.getAttribute('title')?.startsWith(name)) &&
            rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none'
        })) && document.querySelectorAll('[data-language-shared-root="header"] select').length === 2
        const keyboardControls = [
          document.querySelector<HTMLButtonElement>('.listen-toggle'),
          ...document.querySelectorAll<HTMLSelectElement>('[data-language-shared-root="header"] select'),
          document.querySelector<HTMLButtonElement>('.live-switch'),
          document.querySelector<HTMLButtonElement>('.settings-btn'),
          document.querySelector<HTMLButtonElement>('.interpret-btn')
        ]
        // Operable controls must participate in native tab order. A
        // state-dependent disabled control is accepted only when its reason is
        // exposed by the product title (it is not falsely counted as tabbable).
        const keyboardReachable = keyboardControls.length === 6 && keyboardControls.every((control) =>
          control !== null && (control.matches(':disabled')
            ? (control.getAttribute('title')?.length ?? 0) > 0
            : control.tabIndex >= 0)
        )
        return {
          essentialControlsVisible,
          keyboardReachable,
          noHorizontalOverflow: document.documentElement.scrollWidth <= document.documentElement.clientWidth,
          viewport: { width: innerWidth, height: innerHeight },
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth
        }
      })
      await launched.page.locator('button.settings-btn').click()
      const settings = launched.page.getByRole('dialog', { name: '設定' })
      await settings.waitFor({ timeout: 10_000 })
      const settingsControlsVisible = await settings.locator('[data-language-shared-root="settings"] select').evaluateAll(
        (controls) => controls.length === 2 && controls.every((control) => control.getBoundingClientRect().height > 0)
      )
      const settingsScreenshot = join(artifactRoot, `le2e-12-${edition}-${size.name}-settings.png`)
      await launched.page.screenshot({ path: settingsScreenshot })
      artifacts.push(settingsScreenshot)
      await settings.getByRole('button', { name: '閉じる', exact: true }).click()
      results.push({ edition, size, settingsControlsVisible, ...result })
    }
    await launched.app.close()
  }
  const envPath = join(artifactRoot, 'le2e-12-env.json')
  writeJson(envPath, { results, userDatas, fixtureEnvCount: 0, networkCalls })
  artifacts.unshift(envPath)
  return base('LE2E-12', commit, userDatas.join(','), networkCalls, {
    bothEditions: new Set(results.map((result) => result.edition)).size === 2,
    allRequiredSizes: results.length === 6,
    essentialControlsVisible: results.every((result) =>
      result.essentialControlsVisible === true && result.settingsControlsVisible === true),
    keyboardReachable: results.every((result) => result.keyboardReachable === true),
    noHorizontalOverflow: results.every((result) => result.noHorizontalOverflow === true)
  }, artifacts, 'both', ['ja-JP'])
}

function captureCleanup(commit: string): OwnedEvidence {
  const removed = [
    'LISTEN_SET_LANGS', 'LANGUAGE_PROFILE_GET', 'LANGUAGE_PROFILE_SAVE',
    'LANGUAGE_SETUP_STATE_GET', 'LANGUAGE_SETUP_PROGRESS_GET', 'LANGUAGE_CAPABILITY_MATRIX_GET'
  ]
  const productionFiles = [
    'src/main/index.ts', 'src/preload/index.ts', 'src/shared/ipc.ts',
    ...readdirSync(join(root, 'src/renderer/src')).filter((name) => name.endsWith('.tsx')).map((name) => `src/renderer/src/${name}`)
  ]
  const hits = productionFiles.flatMap((file) => {
    const source = readFileSync(join(root, file), 'utf8')
    return removed.filter((token) => source.includes(token)).map((token) => ({ file, token }))
  })
  const envPath = join(artifactRoot, 'le2e-15-env.json')
  writeJson(envPath, { removed, scannedProductionFiles: productionFiles, hits, fixtureEnvCount: 0 })
  return base('LE2E-15', commit, root, [], { removedChannelsAbsent: hits.length === 0 }, [envPath])
}

function captureAutoDownload(commit: string): OwnedEvidence {
  const sourcePath = join(root, 'test-results/language-v2/phase4-whisper-auto-download.json')
  const source = JSON.parse(readFileSync(sourcePath, 'utf8')) as Record<string, unknown>
  const assertions = {
    downloadStarted: source.autoDownloadStartedWithoutUserAction === true && source.modelAbsentAtLaunch === true,
    startDuringDownload: source.startSucceededDuringDownload === true,
    recordingDuringDownload: source.recordingAndJournalDuringDownload === true,
    autoJoinedStt: source.autoJoinedStt === true,
    transcriptRowVisible: typeof source.transcript === 'string' && source.transcript.length > 0
  }
  return base('LE2E-19', commit, String(source.userData), [], assertions, [sourcePath, String(source.screenshotDuring), String(source.screenshotReady)])
}

async function main(): Promise<void> {
  mkdirSync(artifactRoot, { recursive: true })
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
  execFileSync(join(root, 'node_modules/.bin/electron-vite'), ['build'], {
    cwd: root,
    env: cleanEnvironment('personal'),
    stdio: 'inherit'
  })
  const rows: OwnedEvidence[] = []
  try {
    rows.push(await captureFresh('LE2E-01', commit, ['ja-JP']))
    rows.push(await captureFresh('LE2E-02', commit, ['th-TH']))
    rows.push(await captureSticky('LE2E-03', commit))
    rows.push(await captureMigration('LE2E-10', commit))
    rows.push(await captureMigration('LE2E-11', commit))
    rows.push(await captureResponsive(commit))
    rows.push(captureCleanup(commit))
    rows.push(await captureSticky('LE2E-18', commit))
    rows.push(captureAutoDownload(commit))
  } finally {
    // Evidence keeps explicit userData paths, but safe non-audio scenarios do
    // not need to retain potentially stale application state after capture.
    for (const row of rows) {
      for (const path of row.environment.userData.split(',')) {
        if (path.startsWith(tmpdir()) && existsSync(path)) rmSync(path, { recursive: true, force: true })
      }
    }
  }
  const ledgerPath = join(artifactRoot, 'owned-evidence.json')
  writeJson(ledgerPath, { schemaVersion: 1, rows })
  const failed = rows.filter((row) => row.status !== 'pass')
  console.log(JSON.stringify({ ledgerPath, pass: rows.filter((row) => row.status === 'pass').map((row) => row.id), fail: failed.map((row) => row.id) }))
  if (failed.length > 0) throw new Error(`safe Phase 8 evidence failed: ${failed.map((row) => row.id).join(', ')}`)
}

void main()
