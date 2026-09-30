/**
 * 約束3・4 の関門(S9-9 `simul-delivery`): 同時通訳の訳音声が相手に届き、生声は届かない。既定入力を奪われても
 * 戻って続き、どの終わり方でも既定入力が元へ戻る。
 *
 * 画面と同じ入口(S9-2b の /ui/*)で 会議開始 → 「クラウド」(Boost) → 同時通訳 ON にし、次を実機で確かめる:
 *   1. 到達: 会議アプリが読む仮想マイクを別プロセス(audio-record)で録音し、Apple の認識で訳文の語が入っているか
 *   2. 生声: 既定入力を 250ms ごとに観測し、同時通訳の区間で仮想マイク以外を指していた時間が、注入した奪取の窓の外で 0
 *   3. 奪取: 既定入力を物理マイクへ奪う(audio-setup set-default-input)→ 上限時間内に仮想マイクへ戻り、live が続く
 *   4. 復元: 同時通訳 OFF・会議停止・アプリ終了のそれぞれで、既定入力が起動前の値へ戻る(CORE-3 / S6-8)
 * これを ON/OFF の複数周で繰り返す。
 *
 * 注意: 仮想マイクへ流す原文(日本語)は折り返しで録音にも入る。生声の判定は録音ではなく既定入力の観測で行う。
 * vmic-bench(S30-6・S61・S33-4b の変更で動かなくなった)の後継。
 *
 * usage: tsx scripts/e2e/simul-delivery.ts [--pair ja:en|ja:zh] [--cycles 2] [--drifts 2]
 *   cloud の provider credential が要る(.env の OPENAI_API_KEY)。使い捨ての userData で起動する。
 */
import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { parse as parseEnvFile } from 'dotenv'
import type { AppStatus } from '../../src/shared/types'
import { resolveScriptVirtualMic } from '../lib/virtualMic'
import { recordGateRun } from '../release-gates.mjs'
import { describeInput, readAudioStatus, readDefaultInput, waitForDefaultInput } from './lib/defaultInput'
import { E2E_BASE_URL, startDevApp, type DevApp } from './lib/dev-app'
import { requireAppleSpeech } from './lib/speechPreflight'

const execFileAsync = promisify(execFile)
const root = resolve(__dirname, '../..')
const bin = (name: string) => join(root, 'vendor/bin', name)
const virtualMic = resolveScriptVirtualMic(root)
const startedAt = new Date()

/** 奪取から仮想マイクへ戻るまでの上限。再適用の間隔は [0,2,4,10]s(owner 裁定 2026-09-30、S6-8(e))なので 10s+余裕 */
const RECLAIM_LIMIT_MS = 15_000

const PAIRS = {
  'ja:en': {
    my: 'ja', meeting: 'en', voice: 'Kyoko', phrase: '来週の金曜日に予算のレビューを行います', locale: 'en-US',
    keywords: [/\bbudget\b/iu, /\breview\b/iu, /\bfriday\b/iu]
  },
  'ja:zh': {
    my: 'ja', meeting: 'zh', voice: 'Kyoko', phrase: '来週の金曜日に予算のレビューを行います', locale: 'zh-CN',
    keywords: [/预算/u, /审查|审核|评审|审议|检查|回顾/u, /周五|星期五|礼拜五/u]
  }
} as const
type PairId = keyof typeof PAIRS

interface DebugState {
  status: AppStatus
  speakPhase: string
  rtAudioBytes: number
}
interface CheckResult { check: string; outcome: '✅' | '❌'; detail: string }
interface InputSample { t: number; uid: string }

const results: CheckResult[] = []
const push = (check: string, ok: boolean, detail: string) => results.push({ check, outcome: ok ? '✅' : '❌', detail })

function option(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`)
  return at >= 0 && process.argv[at + 1] ? process.argv[at + 1] : fallback
}

function providerCredentialPresent(): boolean {
  if ((process.env.OPENAI_API_KEY ?? '').trim()) return true
  const envFile = join(root, '.env')
  return existsSync(envFile) && (parseEnvFile(readFileSync(envFile)).OPENAI_API_KEY ?? '').trim().length > 0
}

/** 既定入力の連続観測。同時通訳の区間の「仮想マイク以外」の時間を、奪取の窓の内外に分けて数える */
class InputWatcher {
  readonly samples: InputSample[] = []
  private timer: ReturnType<typeof setInterval> | null = null
  private busy = false

  start(): void {
    this.timer = setInterval(() => {
      if (this.busy) return
      this.busy = true
      execFileAsync(bin('audio-setup'), ['status'], { timeout: 5_000 })
        .then(({ stdout }) => { this.samples.push({ t: Date.now(), uid: (JSON.parse(stdout) as { defaultInput: string }).defaultInput }) })
        .catch(() => {})
        .finally(() => { this.busy = false })
    }, 250)
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
  }

  /** [from,to) の区間で既定入力が仮想マイク以外だった時間(ms)。exclude の窓(奪取の注入)の中は数えない */
  offVirtualMs(from: number, to: number, vmicUid: string, exclude: Array<[number, number]>): number {
    const inRange = this.samples.filter((s) => s.t >= from && s.t < to)
    let total = 0
    for (let i = 0; i < inRange.length; i++) {
      const s = inRange[i]
      if (s.uid === vmicUid || exclude.some(([a, b]) => s.t >= a && s.t <= b)) continue
      total += (inRange[i + 1]?.t ?? to) - s.t
    }
    return total
  }
}

async function main(): Promise<void> {
  const pairId = option('pair', 'ja:en') as PairId
  const pair = PAIRS[pairId]
  if (!pair) throw new Error(`unknown --pair ${pairId} (${Object.keys(PAIRS).join(' / ')})`)
  const cycles = Number(option('cycles', '2'))
  const drifts = Number(option('drifts', '2'))
  if (!providerCredentialPresent()) {
    throw new Error(`[preflight] 同時通訳(cloud)の provider credential がありません。OPENAI_API_KEY を環境変数か ${join(root, '.env')} に設定してください`)
  }
  for (const name of ['audio-setup', 'audio-record', 'audio-play', 'stt-apple']) {
    if (!existsSync(bin(name))) throw new Error(`required helper is missing: ${bin(name)}`)
  }
  await requireAppleSpeech([pair.meeting])
  const devices = readAudioStatus(root).devices
  const vmic = devices.find((device) => device.name === virtualMic)
  if (!vmic) throw new Error(`virtual mic not found: ${virtualMic}`)
  const originalInput = readDefaultInput(root)
  const physical = originalInput !== vmic.uid ? originalInput
    : devices.find((device) => device.uid === 'BuiltInMicrophoneDevice')?.uid
  if (!physical) throw new Error('奪取の注入先(物理マイク)が見つかりません')
  console.log(`[startup] pair=${pairId} cycles=${cycles} drifts=${drifts}; default input before launch: ${describeInput(root, originalInput)}`)

  const work = mkdtempSync(join(tmpdir(), 'jido-simul-delivery-'))
  const fixture = makeFixture(work, pair.voice, pair.phrase)
  const watcher = new InputWatcher()
  let dev: DevApp | null = null
  try {
    dev = await startDevApp(root, {
      JIDO_E2E: '1',
      JIDO_VIRTUAL_MIC: virtualMic,
      JIDO_E2E_FEED_DEVICE: virtualMic,
      // 部屋の実音声を取り込まない(run.ts と同じ隔離)。live レーンは JIDO_E2E_FEED_DEVICE の直接取込
      JIDO_E2E_MIC: 'off'
    })
    // 言語の組は画面のヘッダーと同じ言語設定コマンド(set_pair)で保存する(S9-2a)
    await postJson('/listen-start', { meetingLang: pair.meeting, myLang: pair.my })
    await postJson('/listen-stop', {})
    await postJson('/ui/meeting-start', {})
    await postJson('/ui/processing-mode', { mode: 'cloud' })
    const boosted = await waitForState((s) => s.status.processingState.kind === 'boost_active', 30_000)
    push('Boost(画面と同じ入口)', !!boosted, boosted ? 'boost_active' : `processing=${(await getState()).status.processingState.kind}`)
    if (!boosted) return
    watcher.start()

    for (let cycle = 1; cycle <= cycles; cycle++) {
      await runCycle(cycle, { pair, drifts, vmicUid: vmic.uid, physical, originalInput, fixture, work, watcher })
    }

    await postJson('/ui/meeting-stop', {})
    const afterStop = await waitForDefaultInput(root, originalInput, 10_000)
    push('会議停止後の既定入力(約束4)', afterStop === originalInput, `停止後=${describeInput(root, afterStop)}`)
  } finally {
    watcher.stop()
    await dev?.stop()
    rmSync(work, { recursive: true, force: true })
  }
  const afterQuit = await waitForDefaultInput(root, originalInput, 10_000)
  push('終了後の既定入力(約束4)', afterQuit === originalInput, `終了後=${describeInput(root, afterQuit)}(元=${describeInput(root, originalInput)})`)
}

async function runCycle(
  cycle: number,
  ctx: {
    pair: (typeof PAIRS)[PairId]; drifts: number; vmicUid: string; physical: string; originalInput: string
    fixture: string; work: string; watcher: InputWatcher
  }
): Promise<void> {
  const label = `周${cycle}`
  const before = await getState()
  await postJson('/ui/simultaneous', { on: true })
  const live = await waitForState((s) => s.speakPhase === 'live', 15_000)
  if (!live) {
    push(`${label} 同時通訳 ON`, false, `phase=${(await getState()).speakPhase} processing=${(await getState()).status.processingState.kind}`)
    return
  }
  const liveFrom = Date.now()
  const onInput = await waitForDefaultInput(root, ctx.vmicUid, 5_000)
  push(`${label} ON で既定入力が仮想マイク`, onInput === ctx.vmicUid, describeInput(root, onInput))

  const recording = join(ctx.work, `cycle${cycle}.wav`)
  const recorder = spawn(bin('audio-record'), [virtualMic, recording, '--device-uid', ctx.vmicUid, '--channels', '1', '--until-sigterm'],
    { stdio: 'ignore' })
  await delay(1_500)

  // 入力の奪取を注入し、仮想マイクへ戻るまでの時間を測る。戻った後も live が続くこと
  const driftWindows: Array<[number, number]> = []
  const reclaimMs: number[] = []
  for (let k = 1; k <= ctx.drifts; k++) {
    const t0 = Date.now()
    execFileSync(bin('audio-setup'), ['set-default-input', ctx.physical], { stdio: 'ignore', timeout: 10_000 })
    const back = await waitForDefaultInput(root, ctx.vmicUid, RECLAIM_LIMIT_MS)
    const t1 = Date.now()
    driftWindows.push([t0, t1])
    reclaimMs.push(back === ctx.vmicUid ? t1 - t0 : Number.POSITIVE_INFINITY)
    await delay(1_000)
  }
  const reclaimed = reclaimMs.every((ms) => ms <= RECLAIM_LIMIT_MS)
  push(`${label} 奪取から復帰(${ctx.drifts}回)`, reclaimed,
    reclaimMs.map((ms) => (Number.isFinite(ms) ? `${(ms / 1000).toFixed(1)}s` : `>${RECLAIM_LIMIT_MS / 1000}s`)).join(' / '))

  // 相手に届くか: 奪取の後に話し、訳音声が仮想マイクに乗ることを録音で確かめる
  await execFileAsync(bin('audio-play'), [virtualMic, ctx.fixture, '1'], { timeout: 30_000 })
  const spoke = await waitForState((s) => s.rtAudioBytes > before.rtAudioBytes, 30_000)
  await delay(8_000) // 訳音声の再生の終わりまで録る
  const stillLive = (await getState()).speakPhase === 'live'
  push(`${label} 奪取の後も live が続く`, stillLive && !!spoke, `phase=${(await getState()).speakPhase} rt+${(spoke?.rtAudioBytes ?? before.rtAudioBytes) - before.rtAudioBytes}B`)
  const liveTo = Date.now()
  recorder.kill('SIGTERM')
  await new Promise<void>((r) => { recorder.once('exit', () => r()); setTimeout(r, 5_000) })

  const heard = await transcribeRecording(recording, ctx.pair.locale, ctx.work)
  const hits = ctx.pair.keywords.filter((pattern) => pattern.test(heard)).length
  push(`${label} 訳音声が仮想マイクに届く(約束3)`, hits >= 2, `語 ${hits}/${ctx.pair.keywords.length}: ${heard.replace(/\s+/gu, ' ').slice(0, 160) || '(認識なし)'}`)

  // 生声: 同時通訳の区間で、注入した奪取の窓の外に仮想マイク以外を指していた時間
  const offMs = ctx.watcher.offVirtualMs(liveFrom + 5_000, liveTo, ctx.vmicUid, driftWindows)
  push(`${label} 生声の経路なし(奪取の窓の外で仮想マイク以外=0)`, offMs === 0, `${offMs}ms`)

  await postJson('/ui/simultaneous', { on: false })
  const idle = await waitForState((s) => s.speakPhase !== 'live', 10_000)
  const offInput = await waitForDefaultInput(root, ctx.originalInput, 10_000)
  push(`${label} OFF で既定入力が元へ戻る(約束4)`, !!idle && offInput === ctx.originalInput, `phase=${idle?.speakPhase ?? 'live'} 入力=${describeInput(root, offInput)}`)
  await delay(2_000)
}

/** 録音(Float32・機器のレート)を 16kHz PCM16 mono にし、Apple の認識で確定文を得る */
async function transcribeRecording(wav: string, locale: string, work: string): Promise<string> {
  if (!existsSync(wav)) return ''
  const pcmWav = join(work, `${Date.now()}-16k.wav`)
  execFileSync('/usr/bin/afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', wav, pcmWav], { stdio: 'ignore' })
  const pcm = readWavData(readFileSync(pcmWav))
  const child = spawn(bin('stt-apple'), ['run', '--locale', locale], { stdio: ['pipe', 'pipe', 'ignore'] })
  const texts: string[] = []
  let rest = ''
  child.stdout.on('data', (bytes: Buffer) => {
    rest += bytes.toString('utf8')
    let index: number
    while ((index = rest.indexOf('\n')) >= 0) {
      const line = rest.slice(0, index); rest = rest.slice(index + 1)
      try {
        const event = JSON.parse(line) as { type?: string; stream?: string; text?: string }
        if (event.type === 'final' && event.stream === 'accurate' && event.text?.trim()) texts.push(event.text.trim())
      } catch {
        // NDJSON 以外の行は無視する
      }
    }
  })
  const closed = new Promise<void>((r) => child.on('close', () => r()))
  for (let at = 0; at < pcm.length; at += 3_200) {
    if (!child.stdin.write(pcm.subarray(at, at + 3_200))) await new Promise((r) => child.stdin.once('drain', r))
  }
  child.stdin.end()
  await Promise.race([closed, delay(60_000)])
  return texts.join(' ')
}

function readWavData(file: Buffer): Buffer {
  let offset = 12
  while (offset + 8 <= file.length) {
    const id = file.subarray(offset, offset + 4).toString()
    const size = file.readUInt32LE(offset + 4)
    if (id === 'data') return file.subarray(offset + 8, offset + 8 + size)
    offset += 8 + size + (size % 2)
  }
  return Buffer.alloc(0)
}

function makeFixture(work: string, voice: string, phrase: string): string {
  mkdirSync(work, { recursive: true })
  const aiff = join(work, 'phrase.aiff')
  const wav = join(work, 'phrase.wav')
  execFileSync('/usr/bin/say', ['-v', voice, '-o', aiff, phrase])
  execFileSync('/usr/bin/afconvert', ['--no-filler', '-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', aiff, wav])
  return wav
}

async function getState(): Promise<DebugState> {
  const res = await fetch(`${E2E_BASE_URL}/state`, { signal: AbortSignal.timeout(3_000) })
  if (!res.ok) throw new Error(`GET /state returned ${res.status}`)
  return (await res.json()) as DebugState
}

async function waitForState(predicate: (s: DebugState) => boolean, timeoutMs: number): Promise<DebugState | null> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const s = await getState().catch(() => null)
    if (s && predicate(s)) return s
    await delay(400)
  }
  return null
}

async function postJson(path: string, body: unknown): Promise<void> {
  const res = await fetch(`${E2E_BASE_URL}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000)
  })
  if (!res.ok) throw new Error(`POST ${path} returned ${res.status}: ${await res.text()}`)
}

const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

void main()
  .catch((err) => push('実行', false, (err as Error).message))
  .finally(() => {
    console.log('\n=== simul-delivery(約束3・4)===')
    const width = Math.max(...results.map((r) => r.check.length))
    for (const r of results) console.log(`${r.check.padEnd(width)}  ${r.outcome}  ${r.detail}`)
    const passed = results.length > 0 && results.every((r) => r.outcome === '✅') &&
      results.some((r) => r.check.startsWith('終了後の既定入力'))
    // 既定の条件(ja:en・2周以上・奪取2回以上)で通したときだけ関門の記録にする
    const standard = option('pair', 'ja:en') === 'ja:en' && Number(option('cycles', '2')) >= 2 && Number(option('drifts', '2')) >= 2
    if (standard) recordGateRun({ repo: root, gate: 'simul-delivery', ok: passed, checks: results, startedAt })
    else console.log('[gate] simul-delivery: 既定の条件でないので関門の記録にしない')
    process.exitCode = passed ? 0 : 1
  })
