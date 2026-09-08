/**
 * PTT(通訳キー)ジェスチャ判定の共有定数。
 * 旧実装は hotkeys.ts(fn-listenerのHOLD送出)と speak.ts(onFnUpの判定)が
 * 350msを別々に定義しており、片方だけ変えると「押しても何も起きない」状態になった。
 */

import type { PttKey } from './types'

/** 長押し判定(この時間押し続けたら長押し録音を開始) */
export const PTT_HOLD_MS = 350
/** ダブルタップ判定(前回タップからこの時間以内なら2回タップ) */
export const PTT_DOUBLE_TAP_MS = 400

/**
 * S31-1: 通訳ボタンに添えるキーキャップ表示。
 * `PTT_KEY_LABEL`は設定画面の選択肢用の説明文(「Fn(地球儀)キー」)で
 * バッジには長すぎるため、1〜3文字の短縮形を別に持つ。
 *
 * ready=false(入力監視の権限がない/リスナーが起動できない)のときは、
 * 実際に効くフォールバック(⌥Space)を出す。押しても何も起きないキーを
 * 表示し続けるとユーザーは原因に辿り着けない
 */
export const PTT_KEY_BADGE: Record<PttKey, string> = {
  fn: 'Fn',
  rcmd: '右⌘',
  ropt: '右⌥',
  rctrl: '右⌃',
  none: '⌥Space'
}

/** バッジに出す実効ラベル。キー未設定・権限なしは常に⌥Spaceへ倒す */
export function pttBadgeLabel(key: PttKey, ready: boolean, fallbackReady = true): string {
  if (key === 'none' || !ready) return fallbackReady ? PTT_KEY_BADGE.none : ''
  return PTT_KEY_BADGE[key]
}
