import { execFile } from 'node:child_process'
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

const run = promisify(execFile)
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
  await run('swiftc', ['-O', helperSrc, '-o', helperBin])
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

/** R11-2(v3): 仮想マイクを誰かが読んでいるか(通訳モード中のみ意味を持つ) */
export async function isVirtualMicInUse(): Promise<boolean> {
  try {
    const st = await audioStatus()
    const vmic = findVirtualMic(st)
    if (!vmic) return false
    const { stdout } = await run(HELPER, ['running', vmic.uid])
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
