/**
 * PTT(録音キー)ジェスチャ判定の共有定数。
 * 旧実装は hotkeys.ts(fn-listenerのHOLD送出)と speak.ts(onFnUpの判定)が
 * 350msを別々に定義しており、片方だけ変えると「押しても何も起きない」状態になった。
 */

/** 長押し判定(この時間押し続けたら長押し録音を開始) */
export const PTT_HOLD_MS = 350
/** ダブルタップ判定(前回タップからこの時間以内なら2回タップ) */
export const PTT_DOUBLE_TAP_MS = 400
