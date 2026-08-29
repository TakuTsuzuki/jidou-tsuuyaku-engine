import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { extractFile, listPackage } from '@electron/asar'
import { _electron as electron, type ElectronApplication } from 'playwright'

const root = resolve(import.meta.dirname, '../..')
const defaultApp = join(root, 'dist/commercial/mac-arm64/自動通訳くん.app')
const appPath = resolve(process.env.JIDO_COMMERCIAL_100_APP_PATH ?? defaultApp)
const packagedExecutable = join(appPath, 'Contents/MacOS', basename(appPath, '.app'))
// Playwright cannot attach its CDP harness to the Hardened Runtime packaged executable.
// It therefore boots the exact packaged app.asar with the pinned local Electron test host.
// Signature/notary identity remains a separate external ceremony and is never claimed here.
const testHostExecutable = join(root, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
const asarPath = join(appPath, 'Contents/Resources/app.asar')
const packagedResources = join(appPath, 'Contents/Resources')
const userData = mkdtempSync(join(tmpdir(), 'jido-commercial-100-packaged-'))

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')
const includes = (bytes: Buffer, value: string): boolean => bytes.includes(Buffer.from(value, 'utf8'))

function assertPackagedBytes(): {
  appAsarSha256: string
  entries: number
  audioPlaySourceSha256: string
  audioPlayBinarySha256: string
} {
  if (!existsSync(packagedExecutable) || !existsSync(testHostExecutable) || !existsSync(asarPath)) {
    throw new Error(`packaged Commercial app is missing: ${appPath}`)
  }
  const entries = listPackage(asarPath)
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
  if (manifest.schemaVersion !== 1 || manifest.sourceSha256 !== audioPlaySourceSha256 ||
    manifest.binarySha256 !== audioPlayBinarySha256 ||
    JSON.stringify(manifest.behaviorMarkers) !== JSON.stringify(exactMarkers) ||
    !audioPlayBinary.includes(Buffer.from(audioPlaySourceSha256)) ||
    exactMarkers.some((marker) => !audioPlayBinary.includes(Buffer.from(marker)))) {
    throw new Error('packaged audio-play source/Mach-O lineage is stale or incomplete')
  }
  return {
    appAsarSha256: sha256(readFileSync(asarPath)),
    entries: entries.length,
    audioPlaySourceSha256,
    audioPlayBinarySha256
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
    console.error('[commercial-100] invoking unconfigured login')
    await login.click({ force: true })
    await window.waitForTimeout(150)
    const effects = await app.evaluate(() =>
      (globalThis as typeof globalThis & {
        __commercial100Effects?: { external: string[]; network: string[] }
      }).__commercial100Effects ?? { external: [], network: [] }
    )
    if (effects.external.length !== 0 || effects.network.length !== 0) {
      throw new Error(`unconfigured packaged login emitted effects: ${JSON.stringify(effects)}`)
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
    console.log(JSON.stringify({
      ok: true,
      releaseTargetId: 'commercial-100',
      dependencyReleaseTargetId: 'commercial-live-initial',
      contractId: 'Commercial100',
      launchHost: 'pinned-local-electron-loading-packaged-asar',
      packaged,
      unconfiguredLogin: { externalEffects: 0, networkEffects: 0 },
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
})
