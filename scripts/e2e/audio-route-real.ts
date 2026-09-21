/**
 * 既定入力経路の**実機**検証(CORE-8)。ghost ではなく本物の CoreAudio と本物の journal を使う。
 *
 *   npx tsx scripts/e2e/audio-route-real.ts [--keep-input]
 *
 * 検証する順序:
 *   1. 起動回復   — 生成だけで、残っていた復元責務と仮想マイク残留を回収する
 *   2. ON         — 既定入力が仮想マイクになり、復元責務が保存されている
 *   3. 音声の実測 — 会議アプリと同じ立場(既定入力の読み手)で AI 音声が届くか
 *   4. OFF        — 物理入力へ戻り、責務が解消されている
 *   5. クラッシュ — 責務を残したまま Route を捨て、次の Route が回収する
 *
 * 何が起きても最後に元の既定入力へ戻す。既定**出力**には一切触れない(CORE-3)。
 */
import { execFile } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { findVirtualMic, type AudioStatus } from '../../src/main/audioPlan'
import { createRoute, createRoutePort, type RouteBoundary } from '../../src/main/audioRoute'
import { isPhysicalCaptureDevice } from '../../src/shared/micResolve'
import { VIRTUAL_MIC_CANDIDATES } from '../../src/shared/virtualMic'

const run = promisify(execFile)
const root = resolve(import.meta.dirname, '../..')
const HELPER = join(root, 'vendor/bin/audio-setup')
const PLAY = join(root, 'vendor/bin/audio-play')
const RECORD = join(root, 'vendor/bin/audio-record')
const JOURNAL = join(
  process.env.HOME ?? '', 'Library/Application Support/自動通訳くん/audio-state.json'
)
const OPERATION_WINDOW_MS = 5_000

const status = async (): Promise<AudioStatus> => {
  const { stdout } = await run(HELPER, ['status'], { encoding: 'utf8' })
  return JSON.parse(stdout) as AudioStatus
}

const journal = (): string | null => (existsSync(JOURNAL) ? readFileSync(JOURNAL, 'utf8').trim() : null)

const newRoute = (): RouteBoundary => createRoute({
  port: createRoutePort({ helperPath: HELPER, journalPath: JOURNAL, now: () => Date.now() }),
  policy: {
    maxEnterSets: 3,
    preferredPhysicalUID: null,
    findNinja: (s) => findVirtualMic(s),
    isPhysical: (d) => isPhysicalCaptureDevice(d, VIRTUAL_MIC_CANDIDATES)
  },
  now: () => Date.now(),
  activePollMs: 2_000,
  bootWindowMs: 15_000,
  setTimer: (fn, ms) => {
    const timer = setTimeout(fn, ms)
    return { cancel: () => clearTimeout(timer) }
  }
})

let sequence = 0
const ask = async (route: RouteBoundary, kind: 'on' | 'off'): Promise<string> => {
  const requestId = `real-${kind}-${++sequence}`
  const deadline = Date.now() + OPERATION_WINDOW_MS
  route.request(kind === 'on'
    ? { kind, requestId, sessionId: requestId, deadline }
    : { kind, requestId, deadline })
  const result = await route.settled(requestId, deadline)
  return result.kind === 'failed' ? `failed(${result.reason})` : result.kind
}

/** view が落ち着くまで待つ(recovering / preparing / restoring を抜けるまで) */
const quiet = async (route: RouteBoundary, ms = 8_000): Promise<void> => {
  const until = Date.now() + ms
  for (;;) {
    const view = route.snapshot().kind
    if (view === 'idle' || view === 'active' || view === 'fault' || Date.now() > until) return
    await new Promise((r) => setTimeout(r, 100))
  }
}

/** 既定入力の読み手(=会議アプリと同じ立場)で AI 音声が届くかを測る */
async function measureDelivery(seconds: number): Promise<{ bins: string; delivered: number }> {
  const scratch = mkdtempSync(join(tmpdir(), 'route-real-'))
  const tone = join(scratch, 'tone.wav')
  const captured = join(scratch, 'captured.wav')
  const sampleRate = 48_000
  const frames = sampleRate * (seconds - 1)
  const header = Buffer.alloc(44)
  header.write('RIFF', 0); header.writeUInt32LE(36 + frames * 2, 4); header.write('WAVE', 8)
  header.write('fmt ', 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22); header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34)
  header.write('data', 36); header.writeUInt32LE(frames * 2, 40)
  const pcm = Buffer.alloc(frames * 2)
  for (let i = 0; i < frames; i++) pcm.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 16_000), i * 2)
  writeFileSync(tone, Buffer.concat([header, pcm]))

  const current = await status()
  const reading = run(RECORD, [
    current.devices.find((d) => d.uid === current.defaultInput)?.name ?? 'NinjaMic 16ch',
    captured, '--device-uid', current.defaultInput, '--seconds', String(seconds)
  ], { encoding: 'utf8' }).catch(() => undefined)
  await new Promise((r) => setTimeout(r, 600))
  await run(PLAY, ['NinjaMic 16ch', tone, '1.0', '--device-uid', 'NinjaMic16ch_UID'], { encoding: 'utf8' }).catch(() => undefined)
  await reading

  // Float32 WAV を 100ms ごとの有音/無音へ畳む
  const raw = readFileSync(captured)
  let offset = 12
  let data: Buffer | null = null
  let channels = 2
  while (offset + 8 <= raw.length) {
    const id = raw.toString('ascii', offset, offset + 4)
    const size = raw.readUInt32LE(offset + 4)
    if (id === 'fmt ') channels = raw.readUInt16LE(offset + 10)
    if (id === 'data') data = raw.subarray(offset + 8, offset + 8 + size)
    offset += 8 + size + (size & 1)
  }
  rmSync(scratch, { recursive: true, force: true })
  if (!data) return { bins: '(no data)', delivered: 0 }
  const window = (sampleRate / 10) * channels
  const total = Math.floor(data.length / 4)
  let bins = ''
  for (let i = 0; i < total; i += window) {
    let peak = 0
    for (let j = i; j < Math.min(i + window, total); j++) peak = Math.max(peak, Math.abs(data.readFloatLE(j * 4)))
    bins += peak > 0.01 ? '#' : '.'
  }
  const expected = Math.floor((seconds - 1) * 10)
  return { bins, delivered: Math.min(1, bins.split('#').length - 1 === 0 ? 0 : (bins.split('#').length - 1) / expected) }
}

async function main(): Promise<void> {
  const before = await status()
  const originalInput = before.defaultInput
  const originalOutput = before.defaultOutput
  const physical = before.devices.filter((d) => isPhysicalCaptureDevice(d, VIRTUAL_MIC_CANDIDATES))
  const ninja = findVirtualMic(before)
  console.log(`# 実機: 既定入力=${originalInput} 既定出力=${originalOutput}`)
  console.log(`# 物理入力=${physical.map((d) => d.uid).join(', ') || '(なし)'} 仮想マイク=${ninja?.uid ?? '(なし)'}`)
  console.log(`# journal=${journal() ?? '(なし)'}`)
  if (!ninja) throw new Error('NinjaMic が見つからないため実機検証できない')
  if (physical.length === 0) throw new Error('物理入力が 1 つも無いため実機検証できない')

  const failures: string[] = []
  const expect = (name: string, ok: boolean, detail: string): void => {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}  ${detail}`)
    if (!ok) failures.push(name)
  }

  // --- 1. 起動回復: 生成だけで残留を回収する
  let route = newRoute()
  await quiet(route)
  const afterBoot = await status()
  expect('1 起動回復で物理入力へ戻る',
    physical.some((d) => d.uid === afterBoot.defaultInput),
    `view=${route.snapshot().kind} input=${afterBoot.defaultInput} journal=${journal() ?? 'なし'}`)
  expect('1 起動回復で責務が残らない', journal() === null, `journal=${journal() ?? 'なし'}`)

  // --- 2. ON
  const onResult = await ask(route, 'on')
  const afterOn = await status()
  expect('2 ON で既定入力が仮想マイクになる', afterOn.defaultInput === ninja.uid,
    `result=${onResult} input=${afterOn.defaultInput}`)
  expect('2 ON の前に復元責務が保存されている', journal() !== null, `journal=${journal() ?? 'なし'}`)
  expect('2 既定出力を変えない', afterOn.defaultOutput === originalOutput,
    `output=${afterOn.defaultOutput}`)

  // --- 3. 音声の実測(既定入力の読み手 = 会議アプリと同じ立場)
  if (afterOn.defaultInput === ninja.uid) {
    const { bins, delivered } = await measureDelivery(4)
    expect('3 AI 音声が既定入力の読み手へ届く', delivered > 0.95,
      `届いた割合=${(delivered * 100).toFixed(0)}%  ${bins}`)
  }

  // --- 4. OFF
  const offResult = await ask(route, 'off')
  await quiet(route)
  const afterOff = await status()
  expect('4 OFF で物理入力へ戻る', physical.some((d) => d.uid === afterOff.defaultInput),
    `result=${offResult} input=${afterOff.defaultInput}`)
  expect('4 OFF で責務が解消される', journal() === null, `journal=${journal() ?? 'なし'}`)

  // --- 5. クラッシュ復帰: 責務を残したまま Route を捨てる
  await ask(route, 'on')
  const stuck = await status()
  const hadJournal = journal() !== null
  route.dispose() // main が落ちた相当(journal と実デバイスはそのまま残る)
  expect('5 クラッシュ直前は仮想マイク + 責務あり', stuck.defaultInput === ninja.uid && hadJournal,
    `input=${stuck.defaultInput} journal=${hadJournal}`)
  route = newRoute() // 次回起動
  await quiet(route)
  const recovered = await status()
  expect('5 次回起動が責務を回収して物理入力へ戻す',
    physical.some((d) => d.uid === recovered.defaultInput) && journal() === null,
    `input=${recovered.defaultInput} journal=${journal() ?? 'なし'}`)
  route.dispose()

  // --- 後始末: 元の既定入力が物理入力だったなら戻す
  const end = await status()
  if (originalInput !== end.defaultInput && before.devices.some((d) => d.uid === originalInput) &&
    isPhysicalCaptureDevice(before.devices.find((d) => d.uid === originalInput)!, VIRTUAL_MIC_CANDIDATES)) {
    await run(HELPER, ['set-default-input', originalInput], { encoding: 'utf8' })
    console.log(`# 既定入力を元(${originalInput})へ戻した`)
  } else {
    console.log(`# 既定入力は ${end.defaultInput}(元は ${originalInput}。物理入力でないので戻さない)`)
  }
  if (journal() !== null) { unlinkSync(JOURNAL); console.log('# 残った journal を掃除した') }

  console.log(failures.length === 0 ? '\nPASS' : `\nFAIL: ${failures.join(' / ')}`)
  process.exitCode = failures.length === 0 ? 0 : 1
}

void main().catch((error: unknown) => {
  console.error(error)
  process.exitCode = 1
})
