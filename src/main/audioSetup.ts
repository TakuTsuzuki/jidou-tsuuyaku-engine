import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { app, dialog, type BrowserWindow } from 'electron'
import {
  LEGACY_AGG_UIDS,
  findVirtualMic,
  planInterpreterOff,
  planInterpreterOn,
  type AudioStatus,
  type InterpreterState
} from './audioPlan'
import type { AppSystemIssue, SetupSummary, UiLanguage } from '@shared/types'
import { uiText } from '@shared/uiLanguage'
import { appRoot } from './paths'
import { isExpectedNinjaMicBundle, planNinjaMicInstall, type NinjaMicInstalledBundle } from './ninjaMicIdentity'
import {
  decodeNinjaMicWriterDiagnosticsV1,
  type NinjaMicWriterDiagnosticsV1
} from './audio/NinjaMicWriterDiagnostics'
import { swiftHelperNeedsBuild } from './swiftHelper'

const execFileAsync = promisify(execFile)
/**
 * CORE-3 / AP-98 の型: CoreAudio ヘルパーの待ちに期限が無いと、coreaudiod が固まったときに
 * 「既定入力の切替」や「経路の照会」が**永遠に返らず**、通訳区間の開始・終了ごと止まる
 * (呼び出し側は失敗なら扱えるが、返らない相手は扱えない)。既定の期限を全呼び出しへ与え、
 * 固まりを**失敗という事実**へ変換する。長い処理(swiftc compile)は呼び出し側が明示的に延ばす。
 */
const HELPER_TIMEOUT_MS = 10_000
const run = (
  file: string,
  args: readonly string[],
  options: { timeout?: number; maxBuffer?: number } = {}
): Promise<{ stdout: string; stderr: string }> => execFileAsync(file, [...args], {
  encoding: 'utf8',
  timeout: HELPER_TIMEOUT_MS,
  killSignal: 'SIGKILL',
  ...options
})
const projectRoot = appRoot
const HELPER = join(projectRoot, 'vendor/bin/audio-setup')
const HELPER_SRC = join(projectRoot, 'scripts/audio-setup.swift')
const DIAGNOSTICS_HELPER = join(projectRoot, 'vendor/bin/ninjamic-diagnostics')
// S30-14: 仮想マイクは NinjaMic 16ch(identityはninjaMicIdentity.ts、install先=HALプラグイン)。
// BlackHoleは候補・同梱ともに廃止済み(shared/virtualMic.ts のVIRTUAL_MIC_CANDIDATESが単一ソース)
const DRIVER_PKG = join(projectRoot, 'vendor/drivers/NinjaMic.pkg')
const DRIVER_BUNDLE_INFO = '/Library/Audio/Plug-Ins/HAL/NinjaMic.driver/Contents/Info.plist'
const stateFile = (): string => join(app.getPath('userData'), 'audio-state.json')

/**
 * S6の実行部(v3 タップ方式)。既定デバイスの変更は通訳モード区間の既定入力のみ。
 * 計画(audioPlan.ts, テスト済み)をCoreAudioヘルパーで実行する
 */

export interface AudioSetupHelperOptions {
  isPackaged?: boolean
  helperBin?: string
  helperSrc?: string
}

async function ensureHelper(options: AudioSetupHelperOptions = {}): Promise<void> {
  const helperBin = options.helperBin ?? HELPER
  const helperSrc = options.helperSrc ?? HELPER_SRC
  if (!swiftHelperNeedsBuild({
    helperBin,
    helperSrc,
    label: 'audio-setup',
    isPackaged: options.isPackaged
  })) return
  mkdirSync(dirname(helperBin), { recursive: true })
  // compile は秒単位で揺れるので既定の期限より長く取る(固まり検知は残す)
  await run('swiftc', ['-O', helperSrc, '-o', helperBin], { timeout: 180_000 })
}

async function ensureDiagnosticsHelper(): Promise<void> {
  // P23: 配布物のproduction consumerは実行時compileへfallbackしない。
  // preflightで固定したMach-O binaryが欠けたbundleはfail closed。
  if (!existsSync(DIAGNOSTICS_HELPER) || (statSync(DIAGNOSTICS_HELPER).mode & 0o111) === 0) {
    throw new Error('packaged NinjaMic diagnostics binary is missing')
  }
}

export async function audioStatus(options: AudioSetupHelperOptions = {}): Promise<AudioStatus> {
  await ensureHelper(options)
  const { stdout } = await run(options.helperBin ?? HELPER, ['status'])
  return JSON.parse(stdout) as AudioStatus
}

interface StatusRequest {
  id: string
  resolve(status: AudioStatus): void
  reject(error: Error): void
  timer: ReturnType<typeof setTimeout>
}

interface StatusSession {
  child?: ChildProcessWithoutNullStreams
  ready?: Promise<void>
  buffer: string
  requests: Map<string, StatusRequest>
}

/** Mic observation only. Routing mutations and their verification keep audioStatus's one-shot read. */
export class AudioStatusReader {
  private session: StatusSession | null = null
  private nextId = 0

  constructor(private readonly options: AudioSetupHelperOptions & { timeoutMs?: number } = {}) {}

  read(): Promise<AudioStatus> {
    const session = this.session ??= { buffer: '', requests: new Map() }
    let resolve!: (status: AudioStatus) => void
    let reject!: (error: Error) => void
    const promise = new Promise<AudioStatus>((yes, no) => { resolve = yes; reject = no })
    const request: StatusRequest = {
      id: String(++this.nextId), resolve, reject,
      timer: setTimeout(() => this.fail(session, new Error('audio status timeout')), this.options.timeoutMs ?? 5_000)
    }
    session.requests.set(request.id, request)
    void this.send(session, request).catch((error: unknown) => {
      this.fail(session, error instanceof Error ? error : new Error(String(error)))
    })
    return promise
  }

  stop(): void {
    if (this.session) this.fail(this.session, new Error('audio status stopped'))
  }

  private async send(session: StatusSession, request: StatusRequest): Promise<void> {
    await (session.ready ??= this.start(session))
    if (this.session !== session || !session.requests.has(request.id)) return
    session.child!.stdin.write(JSON.stringify({ id: request.id }) + '\n')
  }

  private async start(session: StatusSession): Promise<void> {
    await ensureHelper(this.options)
    if (this.session !== session) return
    const child = spawn(this.options.helperBin ?? HELPER, ['serve-status'], { stdio: ['pipe', 'pipe', 'pipe'] })
    session.child = child
    child.stdout.setEncoding('utf8')
    child.stderr.resume()
    child.stdout.on('data', (chunk: string) => this.receive(session, chunk))
    child.stdout.on('end', () => this.fail(session, new Error('audio status EOF')))
    child.stdout.on('error', (error) => this.fail(session, error))
    child.stdin.on('error', (error) => this.fail(session, error))
    child.on('error', (error) => this.fail(session, error))
    child.on('exit', (code, signal) => this.fail(session, new Error(`audio status exit: ${code ?? signal}`)))
  }

  private receive(session: StatusSession, chunk: string): void {
    if (this.session !== session) return
    session.buffer += chunk
    if (session.buffer.length > 65_536) {
      this.fail(session, new Error('audio status response too large'))
      return
    }
    let newline: number
    while ((newline = session.buffer.indexOf('\n')) >= 0) {
      const line = session.buffer.slice(0, newline)
      session.buffer = session.buffer.slice(newline + 1)
      try {
        const response = JSON.parse(line)
        const request = session.requests.get(response?.id)
        if (!request || !isAudioStatus(response.status)) {
          throw new Error('invalid audio status response')
        }
        clearTimeout(request.timer)
        session.requests.delete(request.id)
        request.resolve(response.status)
      } catch {
        this.fail(session, new Error('invalid audio status response'))
        return
      }
    }
  }

  private fail(session: StatusSession, error: Error): void {
    if (this.session !== session) return
    this.session = null
    for (const request of session.requests.values()) {
      clearTimeout(request.timer)
      request.reject(error)
    }
    session.requests.clear()
    session.child?.stdin.destroy()
    // This child only reads device metadata; there is no audio or journal to drain.
    session.child?.kill('SIGKILL')
  }
}

function isAudioStatus(value: unknown): value is AudioStatus {
  if (!value || typeof value !== 'object') return false
  const status = value as AudioStatus
  return typeof status.defaultInput === 'string' && typeof status.defaultOutput === 'string' &&
    Array.isArray(status.devices) && status.devices.every((device) => device &&
      typeof device.uid === 'string' && typeof device.name === 'string' &&
      Number.isInteger(device.inputs) && device.inputs >= 0 &&
      Number.isInteger(device.outputs) && device.outputs >= 0)
}

/** R11-2(v3): 仮想マイクを誰かが読んでいるか(通訳モード中のみ意味を持つ) */
/**
 * S6-14 v2(AP-95): 仮想マイクを**入力として**IO中の他プロセス数。自分(main)は除く。
 * `null` = ヘルパーが判定できない(旧binary / API不可)。その場合だけ旧判定へ落ちる。
 */
export async function virtualMicInputReaders(
  options: AudioSetupHelperOptions & { excludePids?: readonly number[] } = {}
): Promise<number | null> {
  try {
    const st = await audioStatus(options)
    const vmic = findVirtualMic(st)
    if (!vmic) return null
    const exclude = options.excludePids ?? [process.pid]
    const { stdout } = await run(options.helperBin ?? HELPER, ['input-readers', vmic.uid, ...exclude.map(String)])
    const result = JSON.parse(stdout) as { ok?: unknown; readers?: unknown }
    return result.ok === true && typeof result.readers === 'number' ? result.readers : null
  } catch {
    return null
  }
}

/**
 * R11-2 / S6-14 v2: 会議アプリが仮想マイクを読んでいるか。
 * v2 は入力側の読み手だけを数える(AP-95: live中は自分の audio-play の出力IOで
 * device-wide の IsRunningSomewhere が常に真になり、「読まれていない」を検知できなかった)。
 * 読み手判定が使えない環境だけ旧判定(IsRunningSomewhere)で継続する。
 */
export async function isVirtualMicInUse(options: AudioSetupHelperOptions = {}): Promise<boolean> {
  const readers = await virtualMicInputReaders(options)
  if (readers !== null) return readers > 0
  try {
    const st = await audioStatus(options)
    const vmic = findVirtualMic(st)
    if (!vmic) return false
    const { stdout } = await run(options.helperBin ?? HELPER, ['running', vmic.uid])
    const result = JSON.parse(stdout) as { running?: unknown }
    return result.running === true
  } catch {
    return false
  }
}

/** P23 production consumer for the frozen NinjaMic `nmws` diagnostics ABI. */
export async function ninjaMicWriterDiagnostics(): Promise<NinjaMicWriterDiagnosticsV1> {
  await ensureDiagnosticsHelper()
  const st = await audioStatus()
  const vmic = findVirtualMic(st)
  if (!vmic) throw new Error('NinjaMic device not found')
  const { stdout } = await run(DIAGNOSTICS_HELPER, [vmic.uid], { timeout: 2_000, maxBuffer: 64 * 1024 })
  const result = JSON.parse(stdout) as { ok?: unknown; bytesBase64?: unknown; error?: unknown }
  if (result.ok !== true || typeof result.bytesBase64 !== 'string') {
    throw new Error(typeof result.error === 'string' ? result.error : 'nmws read failed')
  }
  return decodeNinjaMicWriterDiagnosticsV1(Buffer.from(result.bytesBase64, 'base64'))
}

/**
 * S6-1(v3): 同梱ドライバの自動インストール。必要なのは通訳AI音声の注入口
 * 仮想マイクのみ。会議音声の取得はシステム出力タップで行うため旧2chデバイスは不要
 */
export async function ensureDrivers(
  parent: BrowserWindow | null,
  uiLanguage: UiLanguage = 'ja'
): Promise<SetupSummary> {
  const t = uiText.bind(null, uiLanguage)
  let st = await audioStatus()
  const selectedVirtualMic = findVirtualMic(st)
  const ninjaMicDevicePresent = st.devices.some((device) =>
    device.name.toLowerCase().includes('ninjamic 16ch')
  )
  const fallbackDevicePresent = selectedVirtualMic !== undefined && !ninjaMicDevicePresent
  const installed = await readInstalledNinjaMicBundle()
  const installAction = planNinjaMicInstall({
    installed,
    ninjaMicDevicePresent,
    fallbackDevicePresent
  })

  if (installAction === 'none') {
    try {
      await ninjaMicWriterDiagnostics()
      return summarize(st)
    } catch {
      return {
        ...summarize(st),
        issue: audioOutputIssue(
          'audio-output-setup',
          'audio-output-check-failed'
        )
      }
    }
  }
  if (installAction === 'block') {
    return {
      ...summarize(st),
      issue: audioOutputIssue(
        'audio-output-conflict',
        'audio-output-conflict'
      )
    }
  }

  if (!existsSync(DRIVER_PKG)) {
    return {
      ...summarize(st),
      issue: audioOutputIssue(
        'audio-output-package-missing',
        'audio-output-package-missing'
      )
    }
  }

  const updating = installAction === 'update' || installAction === 'migrate'
  const opts = {
    type: 'info' as const,
    title: t('音声セットアップ', 'Audio setup'),
    message: updating
      ? t('仮想マイクドライバを更新します', 'Update the virtual microphone driver')
      : t('仮想マイクドライバをインストールします', 'Install the virtual microphone driver'),
    detail: t(
      '通訳AI音声を会議アプリへ届けるための仮想マイクをインストールします。\nmacOSの管理者パスワードの入力を求められます。',
      'This installs the virtual microphone that delivers interpreted AI speech to your meeting app.\nmacOS will ask for an administrator password.'
    ) + '\n' + t('ドライバの再起動中は、音声が一時的に途切れます。', 'Audio will pause briefly while the driver restarts.'),
    buttons: [updating ? t('更新', 'Update') : t('インストール', 'Install'), t('後で', 'Later')],
    defaultId: 0,
    cancelId: 1
  }
  const { response } = parent
    ? await dialog.showMessageBox(parent, opts)
    : await dialog.showMessageBox(opts)
  if (response !== 0) {
    return {
      ...summarize(st),
      issue: audioOutputIssue(
        'audio-output-setup',
        'audio-output-setup-pending'
      )
    }
  }

  // The user may have installed another version while the dialog was open.
  // The package repeats this check immediately before replacing its destination.
  const latestAction = planNinjaMicInstall({
    installed: await readInstalledNinjaMicBundle(), ninjaMicDevicePresent, fallbackDevicePresent
  })
  if (latestAction === 'block') {
    return { ...summarize(st), issue: audioOutputIssue('audio-output-conflict', 'audio-output-conflict') }
  }
  if (latestAction === 'none') return ensureDrivers(parent, uiLanguage)

  const shell = `installer -pkg \\"${DRIVER_PKG}\\" -target / && (killall coreaudiod || true)`
  try {
    await run('osascript', [
      '-e',
      `do shell script "${shell}" with administrator privileges with prompt "${t('自動通訳くん が仮想マイクドライバをインストールします', '自動通訳くん is installing the virtual microphone driver')}"`
    ])
  } catch {
    return {
      ...summarize(st),
      issue: audioOutputIssue(
        'audio-output-setup',
        'audio-output-setup-failed'
      )
    }
  }

  if (!isExpectedNinjaMicBundle(await readInstalledNinjaMicBundle())) {
    return { ...summarize(st), issue: audioOutputIssue('audio-output-setup', 'audio-output-setup-failed') }
  }

  // coreaudiod再起動後のデバイス出現を待つ(最大20秒)
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 1000))
    try {
      st = await audioStatus()
      if (findVirtualMic(st)) {
        await ninjaMicWriterDiagnostics()
        return summarize(st)
      }
    } catch {
      // coreaudiod再起動中は失敗しうる
    }
  }
  return { ...summarize(st), issue: audioOutputIssue('audio-output-setup', 'audio-output-check-failed') }
}

async function readInstalledNinjaMicBundle(): Promise<NinjaMicInstalledBundle | null> {
  if (!existsSync(dirname(dirname(DRIVER_BUNDLE_INFO)))) return null
  try {
    const { stdout } = await run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', DRIVER_BUNDLE_INFO])
    const info = JSON.parse(stdout) as Record<string, unknown>
    const { CFBundleIdentifier: bundleId, CFBundleVersion: build, CFBundleShortVersionString: version } = info
    if (typeof bundleId !== 'string' || typeof build !== 'string' || typeof version !== 'string') throw new Error('invalid driver metadata')
    return { bundleId, build, version }
  } catch {
    // An unreadable bundle at the owner-controlled path is foreign/unknown and must not be overwritten.
    return { bundleId: '<unreadable>', build: '', version: '' }
  }
}

export interface InterpreterOnResult {
  ok: boolean
  reason?: string
  realMicName: string | null
}

/**
 * S6-8: 通訳モード開始。既定入力→仮想マイク(会議アプリへは無音になり、AI音声だけが届く)。
 * 既定出力・音量には一切触れない(R15)。復元情報はクラッシュ対策でファイルにも保存
 */
export async function interpreterOn(): Promise<InterpreterOnResult> {
  const st = await audioStatus()
  const plan = planInterpreterOn(st)
  if (!plan.ok) return { ok: false, reason: plan.reason, realMicName: null }

  if (plan.prevInput !== null) {
    writeFileSync(
      stateFile(),
      JSON.stringify({ prevInput: plan.prevInput, realMicName: plan.realMicName })
    )
  }
  await run(HELPER, ['set-default-input', plan.setInput])
  const saved = readState()
  return { ok: true, realMicName: plan.realMicName ?? saved?.realMicName ?? null }
}

/** S6-8: 通訳モード終了。既定入力を実マイクへ復元(存在しなければスキップ, S6-5) */
export async function interpreterOff(): Promise<void> {
  const state = readState()
  if (!state) return
  const st = await audioStatus()
  const plan = planInterpreterOff(state, st)
  if (plan.setInput) {
    await run(HELPER, ['set-default-input', plan.setInput])
    const verified = await audioStatus()
    if (verified.defaultInput !== plan.setInput) {
      throw new Error('既定入力の実マイクへの復元を確認できません')
    }
  } else {
    const vmic = findVirtualMic(st)
    if (vmic?.uid === st.defaultInput) {
      throw new Error('復元可能な実マイクが見つかりません')
    }
  }
  try {
    unlinkSync(stateFile())
  } catch {
    // なければ何もしない
  }
}

/** 旧方式(複数出力装置)の残骸をユーザーのMacから掃除する(存在すれば削除) */
export async function removeLegacyAggregate(): Promise<void> {
  try {
    const st = await audioStatus()
    if (st.devices.some((d) => LEGACY_AGG_UIDS.includes(d.uid as (typeof LEGACY_AGG_UIDS)[number]))) {
      await run(HELPER, ['destroy-aggregate'])
    }
  } catch {
    // 掃除は失敗しても起動を妨げない
  }
}

function readState(): (InterpreterState & { realMicName?: string | null }) | null {
  try {
    return JSON.parse(readFileSync(stateFile(), 'utf8'))
  } catch {
    return null
  }
}

function summarize(st: AudioStatus): SetupSummary {
  return { vmic: !!findVirtualMic(st) }
}

function audioOutputIssue(
  code: AppSystemIssue['code'],
  messageId: AppSystemIssue['messageId']
): AppSystemIssue {
  return { code, messageId }
}
