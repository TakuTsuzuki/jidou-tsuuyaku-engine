import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { app, dialog, type BrowserWindow } from 'electron'
import {
  AGG_UID,
  findVirtualMic,
  planInterpreterOff,
  planInterpreterOn,
  type AudioStatus,
  type InterpreterState
} from './audioPlan'
import type { SetupSummary } from '@shared/types'
import { appRoot } from './paths'

const run = promisify(execFile)
const projectRoot = appRoot
const HELPER = join(projectRoot, 'vendor/bin/audio-setup')
const HELPER_SRC = join(projectRoot, 'scripts/audio-setup.swift')
// S30-14: 仮想マイクは NinjaMic 16ch(pkg id: jp.epistra.ninjamic, install先=HALプラグイン)。
// BlackHoleは候補・同梱ともに廃止済み(shared/virtualMic.ts のVIRTUAL_MIC_CANDIDATESが単一ソース)
const DRIVER_PKG = join(projectRoot, 'vendor/drivers/NinjaMic.pkg')
const stateFile = (): string => join(app.getPath('userData'), 'audio-state.json')

/**
 * S6の実行部(v3 タップ方式)。既定デバイスの変更は通訳モード区間の既定入力のみ。
 * 計画(audioPlan.ts, テスト済み)をCoreAudioヘルパーで実行する
 */

async function ensureHelper(): Promise<void> {
  if (existsSync(HELPER) && statSync(HELPER).mtimeMs >= statSync(HELPER_SRC).mtimeMs) return
  mkdirSync(dirname(HELPER), { recursive: true })
  await run('swiftc', ['-O', HELPER_SRC, '-o', HELPER])
}

export async function audioStatus(): Promise<AudioStatus> {
  await ensureHelper()
  const { stdout } = await run(HELPER, ['status'])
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

/**
 * S6-1(v3): 同梱ドライバの自動インストール。必要なのは通訳AI音声の注入口
 * 仮想マイクのみ。会議音声の取得はシステム出力タップで行うため旧2chデバイスは不要
 */
export async function ensureDrivers(parent: BrowserWindow | null): Promise<SetupSummary> {
  let st = await audioStatus()
  if (findVirtualMic(st)) return summarize(st)

  if (!existsSync(DRIVER_PKG)) {
    return { ...summarize(st), error: 'ドライバpkgが見つかりません(vendor/drivers)' }
  }

  const opts = {
    type: 'info' as const,
    title: '初回セットアップ',
    message: '仮想マイクドライバをインストールします',
    detail:
      '通訳AI音声を会議アプリへ届けるための仮想マイクをインストールします。\nmacOSの管理者パスワードの入力を求められます(初回のみ)。',
    buttons: ['インストール', '後で'],
    defaultId: 0,
    cancelId: 1
  }
  const { response } = parent
    ? await dialog.showMessageBox(parent, opts)
    : await dialog.showMessageBox(opts)
  if (response !== 0) {
    return { ...summarize(st), error: 'インストールがスキップされました' }
  }

  const shell = `installer -pkg \\"${DRIVER_PKG}\\" -target / && (killall coreaudiod || true)`
  try {
    await run('osascript', [
      '-e',
      `do shell script "${shell}" with administrator privileges with prompt "自動通訳くん が仮想マイクドライバをインストールします"`
    ])
  } catch (err) {
    return { ...summarize(st), error: `インストール失敗/キャンセル: ${(err as Error).message}` }
  }

  // coreaudiod再起動後のデバイス出現を待つ(最大20秒)
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 1000))
    try {
      st = await audioStatus()
      if (findVirtualMic(st)) break
    } catch {
      // coreaudiod再起動中は失敗しうる
    }
  }
  return summarize(st)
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
    if (st.devices.some((d) => d.uid === AGG_UID)) {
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
