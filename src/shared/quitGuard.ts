/**
 * S30-11: 終了時の片付けに期限を切り、**必ず一度だけ終了する**ための純ロジック。
 *
 * 実地事故(2026-08-11): quit eventで `preventDefault()` したあとの非同期連鎖
 * (議事録保存 → 既定入力の復元)が1つでも固まると `app.exit(0)` に到達せず、
 * **窓を閉じてもプロセスとヘルパーが残るゾンビ状態**になった(AP-09)。
 *
 * ここが壊れても症状は「アプリが終了しない」だけで、テストもtypecheckも通る。
 * だからこそ機構で守る。
 */

export interface QuitGuardDeps {
  /** 片付け(議事録保存・音声経路の復元など)。失敗してもexitは必ず行う */
  cleanup: () => Promise<unknown>
  /** 実際の終了。**必ず1回だけ**呼ばれること */
  exit: () => void
  /** 期限切れの通知(ログ用) */
  onTimeout?: () => void
  /** 片付けの上限ms */
  timeoutMs: number
}

/**
 * 片付けを走らせ、完了か期限切れのどちらか早い方でexitする。
 * exitは重複しない(期限切れ後に片付けが完了しても2回目は呼ばない)。
 */
export function guardedQuit(deps: QuitGuardDeps): void {
  let exited = false
  const exitOnce = (): void => {
    if (exited) return
    exited = true
    deps.exit()
  }
  const timer = setTimeout(() => {
    deps.onTimeout?.()
    exitOnce()
  }, deps.timeoutMs)
  // before-quit is prevented until cleanup or this deadline wins. This timer must
  // stay referenced: unref() can leave Electron alive with no referenced Node
  // handle, so the deadline callback never gets a chance to authorize exit.

  void Promise.resolve()
    .then(() => deps.cleanup())
    .catch(() => {
      // 片付けの失敗は終了を妨げない(保存できなくてもプロセスは畳む)
    })
    .finally(() => {
      clearTimeout(timer)
      exitOnce()
    })
}
