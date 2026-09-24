/**
 * S62-5 demo capture: start the dev app with isolated userData, begin a meeting with
 * meetingLang/myLang, inject 16 kHz PCM16 as the remote party in real time, and capture
 * only the app window every 250 ms.
 *
 *   tsx scripts/experiments/dual-locale-demo.ts <pcm> <outDir> --meeting en --mine ja [--tail 25]
 *
 * Writes <outDir>/frames/NNNNN.png, <outDir>/timeline.json (wall ms per frame and per
 * injected second) and <outDir>/state.json (final segments from the debug API).
 * `winid` (CGWindowList lookup) must be built next to this run: see RUNLOG-DUAL-LOCALE-STT.
 * The isolated profile turns screen-share protection off so that the window can be captured;
 * the owner's settings and history are never loaded.
 */
import { execFile, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { assertDebugPortFree, DevApp, E2E_BASE_URL } from '../e2e/lib/dev-app'

const run = promisify(execFile)
const args = process.argv.slice(2)
const value = (name: string, fallback: string): string => {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : fallback
}
const [pcmPath, outDir] = args
const winid = value('--winid', join(outDir, '..', 'winid'))
const delay = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms))

async function post(path: string, body: Buffer | object): Promise<unknown> {
  const response = await fetch(`${E2E_BASE_URL}${path}`, {
    method: 'POST',
    headers: { 'content-type': Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json' },
    body: Buffer.isBuffer(body) ? Uint8Array.from(body) : JSON.stringify(body)
  })
  if (!response.ok) throw new Error(`${path} ${response.status} ${await response.text()}`)
  return response.json()
}

async function main(): Promise<void> {
  const pcm = readFileSync(resolve(pcmPath))
  mkdirSync(join(outDir, 'frames'), { recursive: true })
  await assertDebugPortFree()
  const userData = mkdtempSync(join(tmpdir(), 'jido-demo-'))
  const meetingLang = value('--meeting', 'en')
  const myLang = value('--mine', 'ja')
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ screenShareProtection: false, uiLanguage: value('--ui', 'ja') }))
  // 画面の言語欄と会議の言語を一致させる(製品の言語設定と同じ経路で読ませる)
  writeFileSync(join(userData, 'language-preferences-v2.json'), JSON.stringify({ schemaVersion: 2, revision: 1,
    selfLanguage: myLang, selfLanguageSource: 'user', otherLanguage: meetingLang, v1MtimeAtMigration: null }))
  const child = spawn('npm', ['run', 'dev', '--', '--', `--user-data-dir=${userData}`], {
    cwd: process.cwd(), env: { ...process.env, JIDO_E2E: '1', JIDO_E2E_MIC: 'off' }, stdio: ['ignore', 'pipe', 'pipe']
  })
  const app = new DevApp(child)
  await app.waitUntilReady(userData, 120_000).catch(async error => { await app.stop(); throw error })
  const frames: number[] = []
  const injected: number[] = []
  let capturing = true
  try {
    await post('/listen-start', { meetingLang, myLang })
    await delay(4_000)
    const { stdout } = await run(winid, ['Electron'])
    const windowId = stdout.trim().split(/\s+/)[0]
    if (!windowId) throw new Error('app window not found')
    const started = Date.now()
    let captureError: unknown = null
    const capture = (async () => {
      for (let index = 0; capturing; index++) {
        const due = started + index * 250
        await delay(Math.max(0, due - Date.now()))
        await run('/usr/sbin/screencapture', ['-x', '-o', '-l', windowId,
          join(outDir, 'frames', `${String(index).padStart(5, '0')}.png`)])
        frames.push(Date.now() - started)
      }
    })().catch(error => { captureError = error; capturing = false })
    await delay(1_000)
    // 実際の取り込みは20ms刻みで届く。1秒ずつ(内部4倍速)まとめて入れると認識の出方が変わる
    // (実測: 同じ音声でも確定の順番が入れ替わった)ので、0.25秒ずつ流す。
    const second = 32_000
    const chunk = 8_000
    const injectStarted = Date.now() - started
    for (let offset = 0; offset < pcm.length; offset += chunk) {
      const due = started + injectStarted + (offset / second) * 1_000
      await delay(Math.max(0, due - Date.now()))
      injected.push(Date.now() - started)
      await post('/inject/meeting', pcm.subarray(offset, offset + chunk))
    }
    // 実会議ではsystem tapが無音も運ぶ。注入後も無音を流し続け、認識の自然な区切りを待つ。
    const tailSeconds = Number(value('--tail', '25'))
    for (let quarter = 0; quarter < tailSeconds * 4; quarter++) {
      const due = started + injectStarted + (pcm.length / second + quarter / 4) * 1_000
      await delay(Math.max(0, due - Date.now()))
      await post('/inject/meeting', Buffer.alloc(chunk))
    }
    capturing = false
    await capture
    if (captureError) throw captureError
    const state = await (await fetch(`${E2E_BASE_URL}/state`)).json() as { segments?: unknown }
    writeFileSync(join(outDir, 'state.json'), JSON.stringify(state.segments ?? [], null, 1))
    writeFileSync(join(outDir, 'timeline.json'), JSON.stringify({ injectStartedMs: injectStarted, frames, injected }, null, 1))
  } finally {
    capturing = false
    await app.stop()
  }
}

void main().catch(error => { console.error(error); process.exitCode = 1 })
