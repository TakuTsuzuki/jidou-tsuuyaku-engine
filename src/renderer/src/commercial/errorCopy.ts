import type { UiLanguage } from '@shared/types'
import { uiText } from '@shared/uiLanguage'
/** UX-SPEC §12 v1 fixed copy. Never render server/provider/database text. */
export interface ErrorCopyEntry {
  title: string
  action: string
  retryable: boolean
}

export const V1_COMMERCIAL_ERROR_CODES = [
  'quota_exhausted',
  'insufficient_balance',
  'supplier_paused',
  'consent_required',
  'not_entitled',
  'frozen',
  'stale_token',
  'server_unavailable',
  'bad_request',
  'rate_limited',
  'not_found',
  'forbidden',
  'admission_token_invalid',
  'admission_campaign_inactive',
  'admission_capacity_reached'
] as const

export const ERROR_COPY_MAP: Record<(typeof V1_COMMERCIAL_ERROR_CODES)[number], ErrorCopyEntry> = {
  quota_exhausted: { title: '残高が不足しています', action: '利用時間を追加するか、端末内処理を使ってください。', retryable: false },
  insufficient_balance: { title: '残高が不足しています', action: '利用時間を追加するか、端末内処理を使ってください。', retryable: false },
  supplier_paused: { title: 'クラウド処理は提供元の都合で一時停止中です', action: '端末内処理で続けます。お支払いは不要です。しばらくして再度お試しください。', retryable: true },
  consent_required: { title: '同意が必要です', action: '現在の利用条件を確認し、同意してください。', retryable: false },
  not_entitled: { title: 'ご利用中のプランがありません', action: '利用時間を追加してください。', retryable: false },
  frozen: { title: 'アカウントが停止されています', action: 'サポートへお問い合わせください。', retryable: false },
  stale_token: { title: 'もう一度サインインしてください', action: 'サインインし直して、もう一度お試しください。', retryable: false },
  server_unavailable: { title: 'サーバに接続できません', action: '接続を確認し、少し待ってから再試行してください。', retryable: true },
  bad_request: { title: 'この操作を完了できません', action: '画面を開き直して、もう一度お試しください。', retryable: false },
  rate_limited: { title: 'リクエストが多すぎます', action: '少し待ってから再試行してください。', retryable: true },
  not_found: { title: '対象が見つかりません', action: '一覧を開き直して、もう一度選んでください。', retryable: false },
  forbidden: { title: 'この操作は許可されていません', action: 'サポートへお問い合わせください。', retryable: false },
  admission_token_invalid: { title: '招待トークンが無効です', action: '招待元から届いたトークンを確認してください。', retryable: false },
  admission_campaign_inactive: { title: '招待トークンを利用できません', action: '新しいトークンを招待元に確認してください。', retryable: false },
  admission_capacity_reached: { title: '今回の受付枠は満員です', action: '次の受付についてサポートへお問い合わせください。', retryable: false }
}

const fallback: ErrorCopyEntry = {
  title: '操作を完了できません',
  action: '少し待ってから再試行してください。',
  retryable: true
}

const ERROR_COPY_EN: Record<keyof typeof ERROR_COPY_MAP, Pick<ErrorCopyEntry, 'title' | 'action'>> = {
  quota_exhausted: { title: 'Insufficient balance', action: 'Add time or use on-device processing.' },
  insufficient_balance: { title: 'Insufficient balance', action: 'Add time or use on-device processing.' },
  supplier_paused: { title: 'Cloud processing is paused by its provider', action: 'Continuing on-device. Nothing to buy; try again later.' },
  consent_required: { title: 'Consent required', action: 'Review and accept the current terms.' },
  not_entitled: { title: 'No active plan', action: 'Add time to continue.' },
  frozen: { title: 'Account suspended', action: 'Contact support.' },
  stale_token: { title: 'Sign in again', action: 'Sign in again, then retry your action.' },
  server_unavailable: { title: 'Could not connect to the server', action: 'Check your connection and try again shortly.' },
  bad_request: { title: 'Could not complete this action', action: 'Reopen this screen and try again.' },
  rate_limited: { title: 'Too many requests', action: 'Wait a moment and try again.' },
  not_found: { title: 'Item not found', action: 'Reopen the list and select the item again.' },
  forbidden: { title: 'Action not permitted', action: 'Contact support.' },
  admission_token_invalid: { title: 'Invalid invitation token', action: 'Check the token from your invitation.' },
  admission_campaign_inactive: { title: 'Invitation unavailable', action: 'Ask your inviter for a new token.' },
  admission_capacity_reached: { title: 'Invitations are full', action: 'Contact support about the next opening.' }
}

export function getCommercialErrorCopy(code: unknown, language: UiLanguage = 'ja'): ErrorCopyEntry {
  if (typeof code !== 'string' || !Object.hasOwn(ERROR_COPY_MAP, code)) return {
    ...fallback,
    title: uiText(language, fallback.title, 'Could not complete this action'),
    action: uiText(language, fallback.action, 'Wait a moment and try again.')
  }
  const key = code as keyof typeof ERROR_COPY_MAP
  const ja = ERROR_COPY_MAP[key]
  const en = ERROR_COPY_EN[key]
  return { ...ja, title: uiText(language, ja.title, en.title), action: uiText(language, ja.action, en.action) }
}
