import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import type { PttKey } from '@shared/types'
import { PTT_KEY_LABEL } from '@shared/types'
import { PTT_HOLD_MS } from '@shared/ptt'

import { appRoot } from './paths'
import { swiftHelperNeedsBuild } from './swiftHelper'

const projectRoot = appRoot
const PTT_BIN = join(projectRoot, 'vendor/bin/fn-listener')
const PTT_SRC = join(projectRoot, 'scripts/fn-listener.swift')

export interface PttHandlers {
  down(): void
  up(): void
  hold(): void // 押下がPTT_HOLD_MS継続(長押し録音の開始)
  combo(): void // 対象キー+他キー(PTT操作としては無視)
}

export interface PttListenerOptions {
  isPackaged?: boolean
  helperBin?: string
  helperSrc?: string
}

let buildFlight: Promise<string> | undefined
export async function startShortcutServiceProcess(isPackaged: boolean): Promise<ChildProcess> {
  const helper = await ensurePttHelper({ isPackaged })
  return spawn(helper, ['--shortcut-service'], { stdio: ['pipe', 'pipe', 'ignore'] })
}

export function ensurePttHelper(options: PttListenerOptions = {}): Promise<string> {
  if (buildFlight) return buildFlight
  const helperBin = options.helperBin ?? PTT_BIN
  const helperSrc = options.helperSrc ?? PTT_SRC
  buildFlight = (async () => {
    if (swiftHelperNeedsBuild({ helperBin, helperSrc, label: 'fn-listener', isPackaged: options.isPackaged })) {
      mkdirSync(dirname(helperBin), { recursive: true })
      if (options.helperBin || options.helperSrc) {
        await promisify(execFile)('swiftc', ['-O', helperSrc, '-o', helperBin])
      } else {
        await promisify(execFile)(process.execPath, [join(projectRoot, 'scripts/build-native-fn-listener.mjs')], {
          cwd: projectRoot, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 60_000
        })
      }
    }
    return helperBin
  })().finally(() => { buildFlight = undefined })
  return buildFlight
}

/**
 * PTTキーのグローバル監視(scripts/fn-listener.swift をspawn)。
 * 対象キーはGUI設定(UserSettings.pttKey)から渡す。
 * 開発時はバイナリが無ければswiftcでビルドする。配布版は同梱バイナリだけを使う。
 * 権限不足・同梱漏れはonStatusで通知。⌥Spaceの登録結果はUI runtimeが別に管理する。
 */
export function startPttListener(
  key: Exclude<PttKey, 'none'>,
  handlers: PttHandlers,
  onStatus: (message: string) => void,
  /** S31-1: 監視が実際に生きているか(false=権限なし/ビルド失敗/プロセス終了)。UIのキーバッジ用 */
  onReady: (ready: boolean) => void = () => {},
  options: PttListenerOptions = {}
): () => void {
  const helperBin = options.helperBin ?? PTT_BIN
  let proc: ChildProcess | null = null
  let holdTimer: ReturnType<typeof setTimeout> | null = null
  let disposed = false

  const run = (): void => {
    if (disposed) return
    proc = spawn(helperBin, [key], { stdio: ['ignore', 'pipe', 'ignore'] })
    let buf = ''
    proc.stdout?.on('data', (d: Buffer) => {
      buf += d.toString()
      let i: number
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim()
        buf = buf.slice(i + 1)
        switch (line) {
          case 'KEY_DOWN':
            handlers.down()
            holdTimer = setTimeout(() => handlers.hold(), PTT_HOLD_MS)
            break
          case 'KEY_UP':
            if (holdTimer) clearTimeout(holdTimer)
            holdTimer = null
            handlers.up()
            break
          case 'KEY_COMBO':
            if (holdTimer) clearTimeout(holdTimer)
            holdTimer = null
            handlers.combo()
            break
          case 'ERR_PERMISSION':
            onReady(false)
            onStatus(
              `${PTT_KEY_LABEL[key]}での通訳には「入力監視」権限が必要です(⚙設定から許可ページを開けます)`
            )
            break
          case 'READY':
            onReady(true)
            break
        }
      }
    })
    proc.on('exit', (code) => {
      proc = null
      onReady(false)
      // 権限付与直後などの再試行(permission errorのexit 2は再起動しない)
      if (!disposed && code !== 2) setTimeout(run, 3000)
    })
  }

  void ensurePttHelper(options).then(run).catch(() => {
    if (disposed) return
    onReady(false)
    onStatus('通訳キーのリスナーを利用できません。設定から再取得してください。')
  })

  return () => {
    disposed = true
    onReady(false)
    if (holdTimer) clearTimeout(holdTimer)
    proc?.kill()
    proc = null
  }
}
