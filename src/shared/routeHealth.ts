/**
 * R11-2 / T81②: 経路ヘルス通知の**重複抑制**。
 *
 * 「会議アプリが仮想マイクを読んでいない」は**設定ミスという静的な状態**で、
 * 直すまで解消しない。通訳区間の開始ごとに評価しているため、抑制が無いと
 * **逐次通訳のたびに同じ警告が鳴り**、やがて読まれなくなる(警告の麻痺)。
 *
 * 麻痺の原因は検証の**頻度**ではなく通知の**重複**なので、
 * ここで「状態が変わったときだけ通知する」を純関数として固定する。
 * T81①(live区間中の継続検証)はこれと**必ず同時に入れる** —— 先に①だけ入れると
 * 検証回数が増えた分そのまま通知が増え、麻痺が悪化する。
 */

/** `raw_mic` = S6-14(v3): 通話中の会議アプリが実マイクを読んでいる(生声が相手に届く) */
export type RouteHealthState = 'unknown' | 'ok' | 'unreachable' | 'raw_mic'

export interface RouteHealthTransition {
  /** 次の状態(通知の有無に関わらず必ず記録する) */
  state: RouteHealthState
  /** この観測で利用者へ通知すべきか */
  notify: boolean
}

/**
 * 直前の状態と今回の観測から、次の状態と通知要否を決める。
 *
 * 通知するのは**到達不能へ落ちた瞬間だけ**。到達不能が続く間は黙る。
 * 一度復旧(ok)したあとに再び落ちたら**また通知する** —— 会議アプリの
 * 再起動や設定変更で経路は実際に生き返るため、これは新しい事象として扱う。
 */
export function applyRouteHealth(prev: RouteHealthState, inUse: boolean): RouteHealthTransition {
  return applyRoutePath(prev, inUse ? 'ok' : 'unreachable')
}

/**
 * S6-14(v3): 実際の読み手で観測したときの遷移。悪い状態(`unreachable` / `raw_mic`)へ入った瞬間と、
 * 悪い状態の種類が変わった瞬間だけ通知する。同じ悪い状態が続く間は黙る。
 */
export function applyRoutePath(
  prev: RouteHealthState,
  observed: Exclude<RouteHealthState, 'unknown'>
): RouteHealthTransition {
  return { state: observed, notify: observed !== 'ok' && observed !== prev }
}
