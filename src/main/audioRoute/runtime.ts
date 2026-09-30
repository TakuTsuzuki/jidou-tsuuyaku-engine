/**
 * 製品の Route インスタンス(main プロセスに 1 個)。
 *
 * 起動回復・通常 OFF・会議終了・quit がすべてここを通る。別の復元 API を作らない(D1)。
 * 生成した時点で `recover`(journal 読み)が走り、残っていた復元責務を回収する。
 */
import { app } from 'electron'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { findVirtualMic } from '../audioPlan'
import { config } from '../config'
import { appRoot } from '../paths'
import { swiftHelperNeedsBuild } from '../swiftHelper'
import { isPhysicalCaptureDevice } from '@shared/micResolve'
import { createRoute, PRODUCT_DRIFT_BACKOFF_MS, PRODUCT_MAX_DRIFT_SETS, type RouteBoundary } from './index'
import { createRoutePort, defaultJournalPath } from './port'

/** 操作 1 つに許す時間。helper 起動と CoreAudio 応答を含む */
const OPERATION_WINDOW_MS = 5_000
/** 起動回復に許す時間 */
const BOOT_WINDOW_MS = 15_000
/** 通訳成立中に既定入力を観測し直す周期(外部奪取に気づくため) */
const ACTIVE_POLL_MS = 2_000

let instance: RouteBoundary | null = null

/** `audio-setup set-default-input` を実行中のプロセスがあるか。確認できないときは「無い」とする */
function setHelperRunning(helperPath: string): boolean {
  try {
    const out = execFileSync('/usr/bin/pgrep', ['-f', `${helperPath} set-default-input`], { encoding: 'utf8', timeout: 2_000 })
    return out.trim().length > 0
  } catch {
    return false // pgrep は該当なしで exit 1
  }
}

export const audioRouteOperationWindowMs = OPERATION_WINDOW_MS

export function audioRoute(): RouteBoundary {
  if (instance) return instance
  const helperPath = join(appRoot, 'vendor/bin/audio-setup')
  instance = createRoute({
    port: createRoutePort({
      helperPath,
      journalPath: defaultJournalPath(app.getPath('userData')),
      now: () => Date.now(),
      // 旧 main が起動した短命 set helper が残っていれば、起動回復を先に進めない(Astra P1-5)
      oldHelpersSettled: () => !setHelperRunning(helperPath),
      prepare: async () => {
        // dev では mtime で自動リビルドする。配布 build では実行時 compile を封鎖済み
        if (!swiftHelperNeedsBuild({ helperBin: helperPath, helperSrc: join(appRoot, 'scripts/audio-setup.swift'), label: 'audio-setup' })) return
        const { execFile } = await import('node:child_process')
        await new Promise<void>((resolve, reject) => {
          execFile('swiftc', ['-O', join(appRoot, 'scripts/audio-setup.swift'), '-o', helperPath],
            { timeout: 180_000 }, (error) => (error ? reject(error) : resolve()))
        })
      }
    }),
    policy: {
      maxEnterSets: 3,
      maxDriftSets: PRODUCT_MAX_DRIFT_SETS,
      driftBackoffMs: PRODUCT_DRIFT_BACKOFF_MS,
      preferredPhysicalUID: null,
      findNinja: (status) => findVirtualMic(status),
      isPhysical: (device) => isPhysicalCaptureDevice(device, config.virtualMic.candidates)
    },
    now: () => Date.now(),
    activePollMs: ACTIVE_POLL_MS,
    bootWindowMs: BOOT_WINDOW_MS,
    operationWindowMs: OPERATION_WINDOW_MS,
    setTimer: (fn, ms) => {
      const timer = setTimeout(fn, ms)
      timer.unref?.()
      return { cancel: () => clearTimeout(timer) }
    }
  })
  return instance
}

/** テストと終了処理のためだけ。プロダクションの通常経路では呼ばない */
export function disposeAudioRoute(): void {
  instance?.dispose()
  instance = null
}
