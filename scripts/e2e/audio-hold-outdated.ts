import { execFile, spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
const root = resolve(import.meta.dirname, '../..')
const scratch = mkdtempSync(join(tmpdir(), 'audio-hold-outdated-'))
const helper = join(scratch, 'audio-setup')

async function main(): Promise<void> {
try {
  await run('swiftc', ['-O', join(root, 'scripts/audio-setup.swift'), '-o', helper], {
    timeout: 180_000,
    env: {
      ...process.env,
      SWIFT_MODULECACHE_PATH: join(scratch, 'swift-module-cache'),
      CLANG_MODULE_CACHE_PATH: join(scratch, 'clang-module-cache')
    }
  })
  const started = Date.now()
  const child = spawn(helper, ['hold', 'BuiltInMicrophoneDevice'], { stdio: ['pipe', 'pipe', 'pipe'] })
  let stdout = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk: string) => { stdout += chunk })
  const result = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('hold did not exit within 2 seconds')) }, 2_000)
    child.once('error', reject)
    child.once('exit', (code, signal) => { clearTimeout(timer); resolve({ code, signal }) })
  })
  const lines = stdout.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as { event?: string })
  console.log(stdout.trim())
  if (result.code !== 2 || result.signal !== null || lines[0]?.event !== 'unsupported') {
    throw new Error(`expected unsupported/exit 2, got ${JSON.stringify({ ...result, lines })}`)
  }
  if (Date.now() - started > 2_000) throw new Error('hold exceeded 2 seconds')
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
}

void main().catch((error: unknown) => {
  console.error(error)
  process.exitCode = 1
})
