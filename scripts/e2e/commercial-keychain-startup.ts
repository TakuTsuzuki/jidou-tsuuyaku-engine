import { _electron as electron } from 'playwright'
import { execFileSync, spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const WORKER_FLAG = '--jido-commercial-credential-worker'
const CHILD_TIMEOUT_MS = 10_000

function sanitizedEnv(): Record<string, string> {
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined))
  for (const key of Object.keys(env)) {
    if (key === 'OPENAI_API_KEY' || key.startsWith('JIDO_COMMERCIAL_')) delete env[key]
  }
  delete env.ELECTRON_RUN_AS_NODE
  Object.assign(env, {
    JIDO_E2E: '1',
    JIDO_PROCESSING_MODE: 'local',
    NODE_ENV: 'test'
  })
  return env
}

function productProcesses(root: string): string[] {
  const rows = execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,command='], {
    encoding: 'utf8',
    maxBuffer: 1_048_576
  }).split('\n').filter(Boolean)
  return rows.filter((row) =>
    row.includes(`${root}/vendor/bin/`) ||
    (row.includes('/Electron') &&
      (row.includes(` ${root}`) || row.includes(`--app-path=${root}`))))
}

async function waitForProductProcessZero(
  root: string,
  stage: string,
  timeoutMs = CHILD_TIMEOUT_MS
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (productProcesses(root).length === 0) return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`worktree product processes remain after ${stage}:\n${productProcesses(root).join('\n')}`)
}

function assertBuiltWorkerGuard(root: string): { bootstrap: string; worker: string; main: string } {
  const mainDir = join(root, 'out/main')
  const bootstrap = readFileSync(join(mainDir, 'index.js'), 'utf8')
  const workerRef = bootstrap.match(/require\("\.\/(credentialWorker-[^"]+\.js)"\)/)?.[1]
  const mainRef = bootstrap.match(/require\("\.\/(index-[^"]+\.js)"\)/)?.[1]
  if (!workerRef || !mainRef) throw new Error('built bootstrap does not contain exact worker/main chunks')

  const fullMainMarkers = [
    'registerLastResortProcessHandlers',
    'requestSingleInstanceLock',
    'BrowserWindow',
    'fn-listener'
  ]
  for (const marker of fullMainMarkers) {
    if (bootstrap.includes(marker)) throw new Error(`bootstrap eagerly contains main marker: ${marker}`)
  }
  const worker = readFileSync(join(mainDir, workerRef), 'utf8')
  for (const marker of fullMainMarkers) {
    if (worker.includes(marker)) throw new Error(`worker chunk contains full-main marker: ${marker}`)
  }
  const main = readFileSync(join(mainDir, mainRef), 'utf8')
  for (const marker of fullMainMarkers) {
    if (!main.includes(marker)) throw new Error(`main chunk missing sensitivity marker: ${marker}`)
  }
  return { bootstrap: 'index.js', worker: workerRef, main: mainRef }
}

function runChild(
  executable: string,
  args: string[],
  env: Record<string, string>,
  timeoutMs = CHILD_TIMEOUT_MS
): Promise<{
  code: number | null
  stdout: string
  stderr: string
}> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { env, stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let settled = false
    const finish = (operation: () => void): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      operation()
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      finish(() => reject(new Error(`child timeout: ${basename(executable)}`)))
    }, timeoutMs)
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
      if (Buffer.byteLength(stdout, 'utf8') > 65_536) child.kill('SIGKILL')
    })
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk
      if (Buffer.byteLength(stderr, 'utf8') > 65_536) child.kill('SIGKILL')
    })
    child.once('error', (error) => finish(() => reject(error)))
    child.once('close', (code) => finish(() => resolve({ code, stdout, stderr })))
    child.stdin.end()
  })
}

async function assertDirectWorkerRejected(root: string, electronExecutable: string): Promise<void> {
  const result = await runChild(electronExecutable, [root, WORKER_FLAG], sanitizedEnv())
  if (result.code !== 65 || result.stdout !== '') {
    throw new Error(`direct worker guard mismatch: code=${result.code}, stdoutBytes=${Buffer.byteLength(result.stdout)}`)
  }
  await waitForProductProcessZero(root, 'direct-worker-negative')
}

async function runLegacyCase(root: string, legacyCredential: string): Promise<{
  visibleAtMs: number
  windowCount: number
}> {
  const userData = mkdtempSync(join(tmpdir(), 'jido-commercial-keychain-legacy-'))
  const startedAt = Date.now()
  try {
    copyFileSync(legacyCredential, join(userData, 'openai-api-key.bin'))
    writeFileSync(join(userData, 'settings.json'), JSON.stringify({
      processingMode: 'local',
      screenShareProtection: true
    }))
    const app = await electron.launch({
      args: [`--user-data-dir=${userData}`, root],
      env: sanitizedEnv(),
      timeout: CHILD_TIMEOUT_MS
    })
    try {
      const window = await app.firstWindow({ timeout: 8_000 })
      const visibleAtMs = Date.now() - startedAt
      const login = window.getByRole('button', { name: 'ログイン', exact: true })
      await login.waitFor({ state: 'visible', timeout: 8_000 })
      if (!(await login.isEnabled())) throw new Error('login is disabled after legacy credential startup')
      await window.waitForTimeout(5_200)
      if (await window.getByText('保存済みのログイン情報を読み込めません').isVisible().catch(() => false)) {
        throw new Error('isolated credential worker did not terminate as missing before deadline')
      }
      const windowCount = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
      if (visibleAtMs > 8_000 || windowCount !== 1 || existsSync(join(userData, 'commercial-auth.bin'))) {
        throw new Error(`legacy case mismatch: visible=${visibleAtMs}, windows=${windowCount}`)
      }
      return { visibleAtMs, windowCount }
    } finally {
      await app.close()
    }
  } finally {
    rmSync(userData, { recursive: true, force: true })
  }
}

async function runCommercialPathCase(root: string, electronExecutable: string): Promise<void> {
  const userData = mkdtempSync(join(tmpdir(), 'jido-commercial-keychain-bound-'))
  const decoyUserData = mkdtempSync(join(tmpdir(), 'jido-commercial-keychain-decoy-'))
  const probeRoot = mkdtempSync(join(tmpdir(), 'jido-commercial-keychain-probe-'))
  try {
    // Requested profile terminates before safeStorage. The decoy profile would
    // enter safeStorage on an invalid blob, so a quick null result proves the
    // worker consumed the parent request instead of its own app.getPath.
    writeFileSync(join(userData, 'commercial-auth-signed-out.json'), '{}')
    writeFileSync(join(decoyUserData, 'commercial-auth.bin'), 'invalid-decoy-credential')
    // Use the same Electron executable as both parent and worker so the
    // production exact-parent guard is exercised without starting the full
    // app, account recovery, renderer, or any network owner.
    writeFileSync(join(probeRoot, 'package.json'), JSON.stringify({ main: 'index.cjs' }))
    writeFileSync(join(probeRoot, 'index.cjs'), `
const { app } = require('electron')
const { spawn } = require('node:child_process')
app.whenReady().then(() => {
  const [targetRoot, userDataPath, decoyUserDataPath] = process.argv.slice(-3)
  const child = spawn(process.execPath, [
    '--user-data-dir=' + decoyUserDataPath,
    targetRoot,
    '${WORKER_FLAG}'
  ], {
    env: process.env,
    stdio: ['pipe', 'pipe', 'pipe']
  })
  let stdout = ''
  let stderrBytes = 0
  const timer = setTimeout(() => child.kill('SIGKILL'), ${CHILD_TIMEOUT_MS})
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => { stdout += chunk })
  child.stderr.on('data', (chunk) => { stderrBytes += chunk.byteLength })
  child.once('close', (code) => {
    clearTimeout(timer)
    try {
      const envelope = JSON.parse(stdout)
      const tokens = envelope && envelope.ok === true ? envelope.tokens : null
      const bound = code === 0 && stderrBytes === 0 && tokens === null
      process.stdout.write(JSON.stringify({ bound, workerExit: code, stderrBytes }))
      app.exit(bound ? 0 : 72)
    } catch {
      process.stdout.write(JSON.stringify({
        available: false,
        workerExit: code,
        stdoutBytes: Buffer.byteLength(stdout),
        stderrBytes,
        parseOk: false
      }))
      app.exit(73)
    }
  })
  child.stdin.end(JSON.stringify({ schemaVersion: 1, userDataPath }))
}).catch(() => app.exit(74))
`)
    const result = await runChild(electronExecutable, [
      `--user-data-dir=${join(probeRoot, 'parent-profile')}`,
      probeRoot,
      root,
      realpathSync(userData),
      realpathSync(decoyUserData)
    ], sanitizedEnv(), CHILD_TIMEOUT_MS * 2)
    const publicResult = JSON.parse(result.stdout || '{}') as {
      bound?: unknown
      workerExit?: unknown
      stderrBytes?: unknown
    }
    if (result.code !== 0 || publicResult.bound !== true ||
      publicResult.workerExit !== 0 || publicResult.stderrBytes !== 0) {
      throw new Error(`temp userData worker binding failed: code=${result.code}, public=${result.stdout}`)
    }
  } finally {
    rmSync(userData, { recursive: true, force: true })
    rmSync(decoyUserData, { recursive: true, force: true })
    rmSync(probeRoot, { recursive: true, force: true })
  }
}

async function main(): Promise<void> {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
  const legacyCredential = process.env.JIDO_LEGACY_OPENAI_CREDENTIAL_PATH
  if (!legacyCredential || !existsSync(legacyCredential)) {
    throw new Error('JIDO_LEGACY_OPENAI_CREDENTIAL_PATH must name the existing encrypted legacy blob')
  }
  const electronExecutable = createRequire(import.meta.url)('electron') as string
  const before = productProcesses(root)
  if (before.length !== 0) throw new Error(`worktree process precondition failed:\n${before.join('\n')}`)

  let failure: unknown = null
  try {
    const chunks = assertBuiltWorkerGuard(root)
    await assertDirectWorkerRejected(root, electronExecutable)
    const legacy = await runLegacyCase(root, legacyCredential)
    await waitForProductProcessZero(root, 'legacy-case')
    await runCommercialPathCase(root, electronExecutable)
    await waitForProductProcessZero(root, 'bound-profile-case')
    process.stdout.write(`${JSON.stringify({
      verdict: 'PASS',
      chunks,
      directWorkerExit: 65,
      visibleAtMs: legacy.visibleAtMs,
      windowCount: legacy.windowCount,
      loginEnabled: true,
      tempUserDataCredentialBound: true,
      beforeProcessCount: before.length,
      afterProcessCount: productProcesses(root).length
    })}\n`)
  } catch (error) {
    failure = error
  } finally {
    try {
      await waitForProductProcessZero(root, 'final-cleanup')
    } catch (cleanupError) {
      failure = failure
        ? new Error(`${failure instanceof Error ? failure.stack ?? failure.message : String(failure)}\n${cleanupError instanceof Error ? cleanupError.stack ?? cleanupError.message : String(cleanupError)}`)
        : cleanupError
    }
  }
  if (failure) throw failure
}

void main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`)
  process.exitCode = 1
})
