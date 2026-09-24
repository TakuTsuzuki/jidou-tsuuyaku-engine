import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, relative, resolve, sep } from 'node:path'
import { extractFile, listPackage } from '@electron/asar'
import { _electron as electron, type ElectronApplication } from 'playwright'
import {
  COMMERCIAL_RUNTIME_CONFIG_RESOURCE_NAME,
  resolveCommercialRuntimeConfigWithPackagedFallback
} from '../../src/main/commercial/config'
import { assertDeclaredPackagedExecutable } from './packaged-executable'
import { copyPackagedAppVerbatim } from './copy-packaged-app'

const root = resolve(import.meta.dirname, '../..')
type PackagedE2ePhase = 'pre-sign-configured' | 'post-sign-release'
const phaseInput = process.env.JIDO_COMMERCIAL_PACKAGED_E2E_PHASE
if (phaseInput !== 'pre-sign-configured' && phaseInput !== 'post-sign-release') {
  throw new Error(
    'JIDO_COMMERCIAL_PACKAGED_E2E_PHASE must be pre-sign-configured or post-sign-release'
  )
}
const e2ePhase: PackagedE2ePhase = phaseInput
const defaultSourceApp = join(root, 'dist/commercial/mac-arm64/自動通訳くん.app')
const sourceAppPath = resolve(process.env.JIDO_COMMERCIAL_100_APP_PATH ?? defaultSourceApp)
const isolatedAppRoot = mkdtempSync(join(tmpdir(), 'jido-commercial-100-app-'))
const appPath = join(isolatedAppRoot, basename(sourceAppPath))
// Playwright cannot attach its CDP harness to the Hardened Runtime packaged executable.
// It therefore boots the exact packaged app.asar with the pinned local Electron test host.
// Signature/notary identity remains a separate external ceremony and is never claimed here.
const testHostExecutable = join(root, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
const asarPath = join(appPath, 'Contents/Resources/app.asar')
const packagedResources = join(appPath, 'Contents/Resources')
const runtimeResourceName = 'commercial-runtime-config.v1.json'
const userData = mkdtempSync(join(tmpdir(), 'jido-commercial-100-packaged-'))
const packageAuthority = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
  build?: { productName?: unknown }
}
const expectedExecutable = packageAuthority.build?.productName

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')
const includes = (bytes: Buffer, value: string): boolean => bytes.includes(Buffer.from(value, 'utf8'))
const sha256Pattern = /^[0-9a-f]{64}$/u

function directoryTreeSha256(directory: string): string {
  const entries: Array<Record<string, string | number>> = []
  const walk = (current: string): void => {
    for (const name of readdirSync(current).sort((left, right) =>
      Buffer.compare(Buffer.from(left), Buffer.from(right)))) {
      const path = join(current, name)
      const logicalPath = relative(directory, path).split(sep).join('/')
      const stat = lstatSync(path)
      const mode = stat.mode & 0o777
      if (stat.isDirectory() && !stat.isSymbolicLink()) {
        entries.push({ path: logicalPath, kind: 'directory', mode })
        walk(path)
      } else if (stat.isFile() && !stat.isSymbolicLink()) {
        entries.push({
          path: logicalPath,
          kind: 'file',
          mode,
          length: stat.size,
          sha256: sha256(readFileSync(path))
        })
      } else if (stat.isSymbolicLink()) {
        entries.push({ path: logicalPath, kind: 'symlink', mode, target: readlinkSync(path) })
      } else {
        throw new Error(`packaged app contains unsupported tree entry: ${logicalPath}`)
      }
    }
  }
  walk(directory)
  return sha256(Buffer.from(JSON.stringify(entries)))
}

if (existsSync(sourceAppPath)) {
  const sourceDirectorySha256 = directoryTreeSha256(sourceAppPath)
  copyPackagedAppVerbatim(sourceAppPath, appPath)
  if (directoryTreeSha256(appPath) !== sourceDirectorySha256) {
    throw new Error('isolated packaged app bytes differ from the signed source app')
  }
}

function verifiedCodeSignature(path: string, deep: boolean): {
  teamId: string | null
  designatedRequirement: string
  hardenedRuntime: boolean
  secureTimestamp: boolean
} {
  const verification = spawnSync('/usr/bin/codesign', [
    '--verify', ...(deep ? ['--deep'] : []), '--strict', '--verbose=4', path
  ], { encoding: 'utf8' })
  if (verification.status !== 0) {
    throw new Error(`packaged code signature is not strict-valid: ${path}`)
  }
  const description = spawnSync('/usr/bin/codesign', ['-dvvv', path], { encoding: 'utf8' })
  if (description.status !== 0) throw new Error(`packaged code signature identity is unreadable: ${path}`)
  const details = `${description.stdout}${description.stderr}`
  const rawTeamId = /^TeamIdentifier=(.+)$/mu.exec(details)?.[1]?.trim()
  const teamId = rawTeamId && rawTeamId !== 'not set' ? rawTeamId : null
  const hardenedRuntime = /^CodeDirectory .+flags=.+\([^)]*runtime[^)]*\)/mu.test(details)
  const timestamp = /^Timestamp=(.+)$/mu.exec(details)?.[1]?.trim()
  const secureTimestamp = Boolean(timestamp && timestamp !== 'none')
  if (/^Signature=adhoc$/mu.test(details) || /flags=.+\([^)]*adhoc[^)]*\)/mu.test(details)) {
    throw new Error(`packaged code signature is ad-hoc: ${path}`)
  }
  const requirementResult = spawnSync('/usr/bin/codesign', ['-d', '-r-', path], { encoding: 'utf8' })
  if (requirementResult.status !== 0) {
    throw new Error(`packaged designated requirement is unreadable: ${path}`)
  }
  const requirementDetails = `${requirementResult.stdout}${requirementResult.stderr}`
  const designatedRequirement = /^designated => (.+)$/mu.exec(requirementDetails)?.[1]?.trim() ?? ''
  return { teamId, designatedRequirement, hardenedRuntime, secureTimestamp }
}

function isExactDeveloperIdRequirement(
  requirement: string,
  teamId: string,
  expectedIdentifier?: string
): boolean {
  return (!expectedIdentifier || requirement.includes(`identifier "${expectedIdentifier}"`)) &&
    requirement.includes('anchor apple generic') &&
    requirement.includes('certificate leaf[field.1.2.840.113635.100.6.1.13]') &&
    requirement.includes(`certificate leaf[subject.OU] = ${teamId}`)
}

function assertPackagedBytes(): {
  appAsarSha256: string
  entries: number
  audioPlaySourceSha256: string
  audioPlayBinarySha256: string
  rootAuthoritySha256: string
  serverAuthoritySha256: string
  supabasePublishableKeySha256: string
  supabaseOrigin: string
  callbackScheme: 'jidotsuyaku'
  codeSignature:
    | { evidenceClass: 'pre-sign-non-release'; verified: false }
    | {
        evidenceClass: 'post-sign-release-admission'
        strictVerified: true
        deepStrictVerified: true
        secureTimestampVerified: true
        expectedTeamId: string
        actualTeamId: string
        developerIdRequirementSha256: string
      }
  appDirectorySha256: string
} {
  const infoPlist = JSON.parse(execFileSync('/usr/bin/plutil', [
    '-convert', 'json', '-o', '-', join(appPath, 'Contents/Info.plist')
  ], { encoding: 'utf8' })) as {
    CFBundleExecutable?: unknown
    CFBundleURLTypes?: Array<{ CFBundleURLName?: unknown; CFBundleURLSchemes?: unknown }>
  }
  assertDeclaredPackagedExecutable(
    appPath,
    infoPlist.CFBundleExecutable,
    typeof expectedExecutable === 'string' ? expectedExecutable : ''
  )
  if (!existsSync(testHostExecutable) || !existsSync(asarPath)) {
    throw new Error(`packaged Commercial app is missing: ${appPath}`)
  }
  const entries = listPackage(asarPath, { isPack: false })
  for (const required of [
    '/out/main/index.js',
    '/out/preload/index.js',
    '/out/renderer/index.html',
    '/out/main/edition-bundle-manifest.json',
    '/out/preload/edition-bundle-manifest.json',
    '/out/renderer/edition-bundle-manifest.json'
  ]) {
    if (!entries.includes(required)) throw new Error(`packaged entry is missing: ${required}`)
  }

  const main = extractFile(asarPath, 'out/main/index.js')
  const preload = extractFile(asarPath, 'out/preload/index.js')
  const renderer = Buffer.concat(
    entries
      .filter((entry) => entry.startsWith('/out/renderer/assets/') && entry.endsWith('.js'))
      .map((entry) => extractFile(asarPath, entry.slice(1)))
  )
  const all = Buffer.concat([main, preload, renderer])
  for (const marker of [
    'commercial-100',
    'Commercial100',
    'docs/planning/RELEASE-ENVIRONMENT-0.3.json#/commercial100',
    'commercial:login',
    'commercial:admission:redeem',
    'commercial:billing:confirm',
    'commercial:support:create',
    'commercial:account:export',
    'commercial:account:delete',
    'commercial:logout',
    'open-url',
    'listen',
    'consecutive',
    'simul'
  ]) {
    if (!includes(all, marker)) throw new Error(`packaged commercial journey marker is missing: ${marker}`)
  }
  for (const manifestPath of [
    'out/main/edition-bundle-manifest.json',
    'out/preload/edition-bundle-manifest.json',
    'out/renderer/edition-bundle-manifest.json'
  ]) {
    const manifest = JSON.parse(extractFile(asarPath, manifestPath).toString('utf8')) as {
      edition?: unknown
      commercialModuleIds?: unknown
    }
    if (manifest.edition !== 'commercial' ||
      !Array.isArray(manifest.commercialModuleIds) || manifest.commercialModuleIds.length === 0) {
      throw new Error(`packaged Commercial manifest is invalid: ${manifestPath}`)
    }
  }
  const audioPlaySource = readFileSync(join(packagedResources, 'scripts/audio-play.swift'))
  const audioPlayBinary = readFileSync(join(packagedResources, 'vendor/bin/audio-play'))
  const manifest = JSON.parse(readFileSync(
    join(packagedResources, 'vendor/bin/audio-play.build.json'), 'utf8'
  )) as {
    schemaVersion?: unknown
    sourceSha256?: unknown
    binarySha256?: unknown
    behaviorMarkers?: unknown
  }
  const audioPlaySourceSha256 = sha256(audioPlaySource)
  const audioPlayBinarySha256 = sha256(audioPlayBinary)
  const exactMarkers = [
    'fixed NinjaMic nmwd BEGIN identity missing',
    'fixed NinjaMic descriptor FINALIZE failed:',
    'write-receipt-v2'
  ]
  if (manifest.schemaVersion !== 2 || manifest.sourceSha256 !== audioPlaySourceSha256 ||
    typeof manifest.binarySha256 !== 'string' || !sha256Pattern.test(manifest.binarySha256) ||
    JSON.stringify(manifest.behaviorMarkers) !== JSON.stringify(exactMarkers) ||
    !audioPlayBinary.includes(Buffer.from(audioPlaySourceSha256)) ||
    exactMarkers.some((marker) => !audioPlayBinary.includes(Buffer.from(marker)))) {
    throw new Error('packaged audio-play source/Mach-O lineage is stale or incomplete')
  }

  // Raw Mach-O bytes necessarily change when codesign replaces the link-time
  // signature. The pre-sign helper gate owns manifest.binarySha256 equality.
  // Only the post-sign phase may produce release-signature admission evidence.
  let codeSignature:
    | { evidenceClass: 'pre-sign-non-release'; verified: false }
    | {
        evidenceClass: 'post-sign-release-admission'
        strictVerified: true
        deepStrictVerified: true
        secureTimestampVerified: true
        expectedTeamId: string
        actualTeamId: string
        developerIdRequirementSha256: string
      } = { evidenceClass: 'pre-sign-non-release', verified: false }
  if (e2ePhase === 'post-sign-release') {
    const helperSignature = verifiedCodeSignature(
      join(packagedResources, 'vendor/bin/audio-play'), false
    )
    const appSignature = verifiedCodeSignature(appPath, true)
    const expectedTeamId = process.env.JIDO_EXPECTED_TEAM_ID?.trim()
    if (!expectedTeamId || !/^[A-Z0-9]{10}$/u.test(expectedTeamId)) {
      throw new Error('JIDO_EXPECTED_TEAM_ID is required and must be a 10-character Team ID')
    }
    if (appSignature.teamId !== expectedTeamId ||
      helperSignature.teamId !== expectedTeamId ||
      !appSignature.hardenedRuntime || !helperSignature.hardenedRuntime ||
      !appSignature.secureTimestamp || !helperSignature.secureTimestamp ||
      !isExactDeveloperIdRequirement(
        appSignature.designatedRequirement,
        expectedTeamId,
        'com.takutsuzuki.jido-tsuyaku-kun'
      ) ||
      !isExactDeveloperIdRequirement(helperSignature.designatedRequirement, expectedTeamId)) {
      throw new Error('packaged Developer ID requirement does not match the expected release identity')
    }
    codeSignature = {
      evidenceClass: 'post-sign-release-admission',
      strictVerified: true,
      deepStrictVerified: true,
      secureTimestampVerified: true,
      expectedTeamId,
      actualTeamId: appSignature.teamId,
      developerIdRequirementSha256: sha256(Buffer.from(appSignature.designatedRequirement))
    }
  }
  if (COMMERCIAL_RUNTIME_CONFIG_RESOURCE_NAME !== runtimeResourceName) {
    throw new Error('packaged runtime resource name drifted between producer and oracle')
  }
  const runtimeResourcePath = join(packagedResources, runtimeResourceName)
  const runtime = resolveCommercialRuntimeConfigWithPackagedFallback({}, runtimeResourcePath)
  if (!runtime || !runtime.supabaseAnonKey.startsWith('sb_publishable_')) {
    throw new Error('packaged Commercial runtime config is missing, drifted, or not publishable-key-only')
  }

  if (!Array.isArray(infoPlist.CFBundleURLTypes) || infoPlist.CFBundleURLTypes.length !== 1 ||
    infoPlist.CFBundleURLTypes[0]?.CFBundleURLName !== '自動通訳くん Commercial OAuth callback' ||
    JSON.stringify(infoPlist.CFBundleURLTypes[0]?.CFBundleURLSchemes) !== JSON.stringify(['jidotsuyaku'])) {
    throw new Error('packaged Info.plist does not declare the exact Commercial OAuth callback scheme')
  }
  return {
    appAsarSha256: sha256(readFileSync(asarPath)),
    entries: entries.length,
    audioPlaySourceSha256,
    audioPlayBinarySha256,
    rootAuthoritySha256: runtime.endpointMetadataSha256,
    serverAuthoritySha256: runtime.credentialMetadataSha256,
    supabasePublishableKeySha256: createHash('sha256').update(runtime.supabaseAnonKey).digest('hex'),
    supabaseOrigin: runtime.supabaseUrl,
    callbackScheme: 'jidotsuyaku',
    codeSignature,
    appDirectorySha256: directoryTreeSha256(appPath)
  }
}

async function main(): Promise<void> {
  console.error('[commercial-100] validating packaged bytes')
  const packaged = assertPackagedBytes()
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (key.startsWith('JIDO_COMMERCIAL_')) delete env[key]
  }
  env.JIDO_EDITION = 'commercial'

  let app: ElectronApplication | null = null
  try {
    console.error('[commercial-100] launching packaged app')
    app = await electron.launch({
      args: [asarPath, `--user-data-dir=${userData}`],
      cwd: root,
      env: env as Record<string, string>
    })
    console.error('[commercial-100] waiting for first window')
    const window = await app.firstWindow()
    console.error('[commercial-100] waiting for renderer')
    await window.waitForLoadState('domcontentloaded')
    console.error('[commercial-100] installing effect probes')
    await app.evaluate(({ shell, session }) => {
      const state = { external: [] as string[], network: [] as string[] }
      ;(globalThis as typeof globalThis & { __commercial100Effects?: typeof state }).__commercial100Effects = state
      shell.openExternal = async (url: string) => { state.external.push(url) }
      session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
        if (/^https?:/u.test(details.url)) state.network.push(details.url)
        callback({ cancel: true })
      })
    })
    const login = window.getByRole('button', { name: 'ログイン', exact: true })
    console.error('[commercial-100] waiting for login entrypoint')
    await login.waitFor()
    if (!await login.isEnabled()) throw new Error('unauthenticated packaged login is not actionable')
    const summary = window.locator('[data-commercial-header-status]')
    const state = summary.locator('[data-commercial-cloud-availability]')
    await state.waitFor()
    const unauthenticatedUi = {
      state: (await state.textContent())?.trim() ?? '',
      availabilityState: await state.getAttribute('data-commercial-cloud-availability'),
      mode: await state.getAttribute('data-commercial-processing-mode'),
      actionCount: await summary.getByRole('button').count(),
      pillCount: await summary.locator('.badge').count(),
      statusText: (await window.locator('header .status').innerText()).trim()
    }
    if (unauthenticatedUi.state !== 'ローカル処理' ||
      unauthenticatedUi.availabilityState !== 'login-required' ||
      unauthenticatedUi.mode !== 'local' ||
      unauthenticatedUi.actionCount !== 1 ||
      unauthenticatedUi.pillCount !== 0 ||
      unauthenticatedUi.statusText.includes('ログイン後に利用状況') ||
      unauthenticatedUi.statusText.includes('モード:') ||
      unauthenticatedUi.statusText.includes('クラウド利用:') ||
      unauthenticatedUi.statusText.includes('クラウド(ハイパフォーマンス)') ||
      unauthenticatedUi.statusText.includes('クラウド（ハイパフォーマンス）')) {
      throw new Error(`unauthenticated Commercial UI is not truthful: ${JSON.stringify(unauthenticatedUi)}`)
    }
    const effectsBeforeClick = await app.evaluate(() =>
      (globalThis as typeof globalThis & {
        __commercial100Effects?: { external: string[]; network: string[] }
      }).__commercial100Effects ?? { external: [], network: [] }
    )
    if (effectsBeforeClick.external.length !== 0 || effectsBeforeClick.network.length !== 0) {
      throw new Error(`packaged login caused an effect before click: ${JSON.stringify(effectsBeforeClick)}`)
    }
    console.error('[commercial-100] invoking configured packaged login')
    await login.click()
    await window.waitForTimeout(150)
    const effects = await app.evaluate(() =>
      (globalThis as typeof globalThis & {
        __commercial100Effects?: { external: string[]; network: string[] }
      }).__commercial100Effects ?? { external: [], network: [] }
    )
    if (effects.external.length !== 1 || effects.network.length !== 0) {
      throw new Error(`configured packaged login did not reach the intercepted authorize URL: ${JSON.stringify(effects)}`)
    }
    const authorize = new URL(effects.external[0])
    const exactSearchKeys = [
      'code_challenge', 'code_challenge_method', 'provider', 'redirect_to', 'response_type', 'state'
    ]
    if (authorize.protocol !== 'https:' || authorize.origin !== packaged.supabaseOrigin ||
      authorize.pathname !== '/auth/v1/authorize' ||
      JSON.stringify([...authorize.searchParams.keys()].sort()) !== JSON.stringify(exactSearchKeys) ||
      authorize.searchParams.get('provider') !== 'google' ||
      authorize.searchParams.get('response_type') !== 'code' ||
      authorize.searchParams.get('redirect_to') !== 'jidotsuyaku://auth/callback' ||
      authorize.searchParams.get('code_challenge_method') !== 'S256' ||
      !/^[A-Za-z0-9_-]{43}$/u.test(authorize.searchParams.get('code_challenge') ?? '') ||
      !/^[A-Za-z0-9_-]{43}$/u.test(authorize.searchParams.get('state') ?? '')) {
      throw new Error(`configured packaged authorize URL is invalid: ${authorize.toString()}`)
    }
    if (directoryTreeSha256(appPath) !== packaged.appDirectorySha256) {
      throw new Error('packaged app directory tree changed during configured login')
    }
    console.error('[commercial-100] requesting production app quit')
    const child = app.process()
    const exited = new Promise<boolean>((resolveExit) => {
      if (child.exitCode !== null) return resolveExit(true)
      const timeout = setTimeout(() => resolveExit(false), 10_000)
      const done = (): void => {
        clearTimeout(timeout)
        resolveExit(true)
      }
      child.once('exit', done)
      app?.once('close', done)
    })
    await app.evaluate(({ app: electronApp }) => {
      // Return to the Playwright transport before quit starts. A synchronous
      // app.quit() can close that transport before evaluate has acknowledged
      // the request, turning a successful production exit into a false RED.
      setTimeout(() => electronApp.quit(), 0)
      return true
    }).catch((error: unknown) => {
      throw new Error(`cannot request packaged production quit: ${String(error)}`)
    })
    if (!await exited) throw new Error('packaged production quit exceeded 10 seconds')
    app = null
    if (directoryTreeSha256(appPath) !== packaged.appDirectorySha256) {
      throw new Error('packaged app directory tree changed during production quit')
    }
    if (e2ePhase === 'post-sign-release') {
      verifiedCodeSignature(join(packagedResources, 'vendor/bin/audio-play'), false)
      verifiedCodeSignature(appPath, true)
    }
    console.log(JSON.stringify({
      ok: true,
      releaseTargetId: 'commercial-100',
      dependencyReleaseTargetId: 'commercial-live-initial',
      contractId: 'Commercial100',
      e2ePhase,
      evidenceClass: e2ePhase === 'post-sign-release'
        ? 'release-artifact-admission'
        : 'configured-login-non-release',
      launchHost: 'pinned-local-electron-loading-packaged-asar',
      packaged,
      unauthenticatedUi,
      configuredLogin: {
        preClickExternalEffects: 0,
        preClickNetworkEffects: 0,
        interceptedExternalEffects: 1,
        actualExternalEffects: 0,
        networkEffects: 0
      },
      productionQuitWithinMs: 10_000
    }))
  } finally {
    app?.process().kill('SIGKILL')
    rmSync(userData, { recursive: true, force: true })
  }
}

void main().catch((error) => {
  console.error(error)
  process.exitCode = 1
}).finally(() => {
  rmSync(isolatedAppRoot, { recursive: true, force: true })
  rmSync(userData, { recursive: true, force: true })
})
