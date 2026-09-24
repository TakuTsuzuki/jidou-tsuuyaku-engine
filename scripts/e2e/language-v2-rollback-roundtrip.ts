/**
 * LE2E-17: production-like V1 -> V2 -> old build -> V2 round trip.
 *
 * The old Personal build is archived into /tmp and uses its real settings IPC.
 * No language/provider/UI fixture is injected and no translation feature starts.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright'
import type { LanguagePreferencesSnapshot } from '../../src/shared/languagePreferences'

const root = resolve(import.meta.dirname, '../..')
const oldCommit = '35a0a3c7338ef907152ede3bea648750a869c408'
const noticeCopy = '旧バージョンで言語設定が変更された可能性があります'
const artifactRoot = join(root, 'test-results/language-v2/le2e-17')
const forbiddenFixtureVariables = [
  'JIDO_E2E',
  'JIDO_E2E_UI_PARITY',
  'JIDO_LANGUAGE_FIXTURE',
  'JIDO_CAPABILITY_FIXTURE',
  'JIDO_BILLING_FIXTURE'
] as const

function cleanEnvironment(): Record<string, string> {
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined).filter(([name]) =>
    !forbiddenFixtureVariables.includes(name as typeof forbiddenFixtureVariables[number]) &&
    !/(?:API[_-]?KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/iu.test(name)))
  return { ...env, NODE_ENV: 'production', JIDO_EDITION: 'personal' }
}

function sha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`)
}

function buildCurrent(env: Record<string, string>): void {
  execFileSync(join(root, 'node_modules/.bin/electron-vite'), ['build'], {
    cwd: root,
    env,
    stdio: 'inherit'
  })
}

function buildOld(env: Record<string, string>, oldRoot: string): void {
  const archive = join(oldRoot, 'old.tar')
  execFileSync('git', ['archive', '--format=tar', oldCommit, '-o', archive], { cwd: root })
  execFileSync('tar', ['-xf', archive, '-C', oldRoot])
  rmSync(archive)
  symlinkSync(join(root, 'node_modules'), join(oldRoot, 'node_modules'))
  execFileSync(join(oldRoot, 'node_modules/.bin/electron-vite'), ['build'], {
    cwd: oldRoot,
    env,
    stdio: 'inherit'
  })
}

async function launch(
  main: string,
  userData: string,
  env: Record<string, string>,
  netlog: string
): Promise<{ app: ElectronApplication; page: Page; rendererNetworkCalls: string[] }> {
  const rendererNetworkCalls: string[] = []
  const app = await electron.launch({
    cwd: userData,
    args: [
      `--user-data-dir=${userData}`,
      `--log-net-log=${netlog}`,
      '--lang=ja-JP',
      main
    ],
    env
  })
  const page = await app.firstWindow({ timeout: 30_000 })
  page.on('request', (request) => {
    if (/^https?:/u.test(request.url())) rendererNetworkCalls.push(request.url())
  })
  return { app, page, rendererNetworkCalls }
}

async function saveOldPair(
  main: string,
  userData: string,
  env: Record<string, string>,
  pair: { readonly myLang: 'ja' | 'en' | 'ko'; readonly meetingLang: 'ja' | 'en' | 'ko' },
  label: string
): Promise<{ rendererNetworkCalls: string[]; settings: unknown }> {
  let app: ElectronApplication | null = null
  try {
    const launched = await launch(main, userData, env, join(artifactRoot, `${label}-netlog.json`))
    app = launched.app
    const settings = await launched.page.evaluate(async (next) => {
      if (!window.cockpit?.saveSettings) throw new Error('old build settings IPC unavailable')
      // 旧 build の settings IPC は legacy の myLang/meetingLang を受け付けた(現行型には無い)。往復試験の意図どおり旧形式で書く
      return window.cockpit.saveSettings(next as unknown as Parameters<typeof window.cockpit.saveSettings>[0])
    }, pair)
    await launched.page.screenshot({ path: join(artifactRoot, `${label}.png`) })
    return { rendererNetworkCalls: launched.rendererNetworkCalls, settings }
  } finally {
    await app?.close().catch(() => undefined)
  }
}

async function launchV2(
  userData: string,
  env: Record<string, string>,
  label: string
): Promise<{
  app: ElectronApplication
  page: Page
  snapshot: LanguagePreferencesSnapshot
  rendererNetworkCalls: string[]
}> {
  const launched = await launch(
    join(root, 'out/main/index.js'),
    userData,
    env,
    join(artifactRoot, `${label}-netlog.json`)
  )
  await launched.page.locator('[data-language-shared-root="header"]').waitFor({ timeout: 30_000 })
  const snapshot = await launched.page.evaluate(async () => {
    const result = await window.cockpit?.languagePreferencesSnapshot()
    if (!result?.ok) throw new Error(`V2 snapshot unavailable: ${result?.reason ?? 'missing preload'}`)
    return result.snapshot
  })
  return { ...launched, snapshot }
}

async function main(): Promise<void> {
  mkdirSync(artifactRoot, { recursive: true })
  const env = cleanEnvironment()
  const residualFixtures = forbiddenFixtureVariables.filter((name) => env[name] !== undefined)
  if (residualFixtures.length > 0) throw new Error(`fixture env refused: ${residualFixtures.join(',')}`)

  const oldRoot = mkdtempSync(join(tmpdir(), 'jido-le2e17-old-'))
  const userData = mkdtempSync(join(tmpdir(), 'jido-le2e17-user-'))
  const currentCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
  const networkCalls: string[] = []
  let migrated: LanguagePreferencesSnapshot | null = null
  let afterRollback: LanguagePreferencesSnapshot | null = null
  let restarted: LanguagePreferencesSnapshot | null = null
  let rollbackNoticeCount = 0
  let restartNoticeCount = 0

  try {
    buildCurrent(env)
    buildOld(env, oldRoot)
    const oldMain = join(oldRoot, 'out/main/index.js')

    const firstV1 = await saveOldPair(
      oldMain,
      userData,
      env,
      { myLang: 'ja', meetingLang: 'en' },
      '01-v1-initial'
    )
    networkCalls.push(...firstV1.rendererNetworkCalls)

    const firstV2 = await launchV2(userData, env, '02-v2-migrated')
    migrated = firstV2.snapshot
    networkCalls.push(...firstV2.rendererNetworkCalls)
    await firstV2.page.screenshot({ path: join(artifactRoot, '02-v2-migrated.png') })
    await firstV2.app.close()

    const rollbackV1 = await saveOldPair(
      oldMain,
      userData,
      env,
      { myLang: 'ko', meetingLang: 'ja' },
      '03-v1-rollback-change'
    )
    networkCalls.push(...rollbackV1.rendererNetworkCalls)

    const returnedV2 = await launchV2(userData, env, '04-v2-returned')
    afterRollback = returnedV2.snapshot
    networkCalls.push(...returnedV2.rendererNetworkCalls)
    const notice = returnedV2.page.getByText(noticeCopy, { exact: true })
    await notice.waitFor({ timeout: 10_000 })
    rollbackNoticeCount = await notice.count()
    await returnedV2.page.screenshot({ path: join(artifactRoot, '04-v2-returned-notice.png') })
    await returnedV2.app.close()

    const finalV2 = await launchV2(userData, env, '05-v2-restarted')
    restarted = finalV2.snapshot
    networkCalls.push(...finalV2.rendererNetworkCalls)
    restartNoticeCount = await finalV2.page.getByText(noticeCopy, { exact: true }).count()
    await finalV2.page.screenshot({ path: join(artifactRoot, '05-v2-restarted.png') })
    await finalV2.app.close()

    const v1 = JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf8')) as Record<string, unknown>
    const v2Path = join(userData, 'language-preferences-v2.json')
    const v1RoundTripNoRemigration =
      migrated.preferences.selfLanguage === 'ja' &&
      migrated.preferences.otherLanguage === 'en' &&
      v1.myLang === 'ko' &&
      v1.meetingLang === 'ja' &&
      afterRollback.preferences.selfLanguage === 'ja' &&
      afterRollback.preferences.otherLanguage === 'en' &&
      restarted.preferences.selfLanguage === 'ja' &&
      restarted.preferences.otherLanguage === 'en'
    const noticeOnce =
      afterRollback.issue === 'v1_modified_after_rollback' &&
      rollbackNoticeCount === 1 &&
      restarted.issue === 'none' &&
      restartNoticeCount === 0
    const evidence = {
      id: 'LE2E-17',
      status: v1RoundTripNoRemigration && noticeOnce ? 'pass' : 'fail',
      commit: currentCommit,
      oldCommit,
      capturedAt: new Date().toISOString(),
      environment: {
        edition: 'personal',
        packaged: false,
        userData,
        provider: 'not_applicable',
        fixtureEnvCount: 0,
        networkCalls,
        externalWrites: 0
      },
      assertions: { v1RoundTripNoRemigration, noticeOnce },
      detail: { migrated, afterRollback, restarted, rollbackNoticeCount, restartNoticeCount, v1 },
      hashes: { v1SettingsSha256: sha256(join(userData, 'settings.json')), v2PreferencesSha256: sha256(v2Path) },
      artifacts: [
        join(artifactRoot, 'le2e-17-evidence.json'),
        join(artifactRoot, '04-v2-returned-notice.png'),
        join(artifactRoot, '05-v2-restarted.png')
      ]
    }
    writeJson(join(artifactRoot, 'le2e-17-evidence.json'), evidence)
    if (evidence.status !== 'pass') throw new Error(`LE2E-17 failed: ${JSON.stringify(evidence)}`)
    console.log(JSON.stringify(evidence, null, 2))
  } finally {
    rmSync(oldRoot, { recursive: true, force: true })
  }
}

void main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
