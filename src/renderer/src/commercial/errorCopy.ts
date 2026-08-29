/** UX-SPEC §12 v1 fixed copy. Never render server/provider/database text. */
export interface ErrorCopyEntry {
  title: string
  action: string
  retryable: boolean
}

export const V1_COMMERCIAL_ERROR_CODES = [
  'quota_exhausted',
  'insufficient_balance',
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
  quota_exhausted: { title: '残高が不足しています', action: 'pack購入を確認するか、ローカル通訳に切り替える', retryable: false },
  insufficient_balance: { title: '残高が不足しています', action: 'pack購入を確認するか、ローカル通訳に切り替える', retryable: false },
  consent_required: { title: '同意が必要です', action: '現行の利用規約・プライバシー文面へ同意する', retryable: false },
  not_entitled: { title: 'ご利用中のプランがありません', action: 'pack購入を行う', retryable: false },
  frozen: { title: 'アカウントが停止されています', action: '安全な理由説明とサポート窓口の案内を表示し、自動での再試行は行わない', retryable: false },
  stale_token: { title: '再ログインが必要です', action: '再ログインして、行おうとしていた操作へ戻る', retryable: false },
  server_unavailable: { title: 'サーバに接続できません', action: '進行中の会議への影響有無を分けて表示し、backoffで再試行する', retryable: true },
  bad_request: { title: 'この操作を完了できません', action: '画面を更新してから、もう一度操作する', retryable: false },
  rate_limited: { title: 'リクエストが多すぎます', action: '少し待ってから再試行する', retryable: true },
  not_found: { title: '対象が見つかりません', action: '対象を個別に特定させず、一覧画面へ戻る', retryable: false },
  forbidden: { title: 'この操作は許可されていません', action: '安全な理由説明とサポート窓口の案内を表示し、自動での再試行は行わない', retryable: false },
  admission_token_invalid: { title: '招待トークンが無効です', action: '招待元から共有されたトークンを確認する', retryable: false },
  admission_campaign_inactive: { title: '招待トークンを利用できません', action: '期限切れ、停止または失効しているため、招待元に確認する', retryable: false },
  admission_capacity_reached: { title: '今回の受付枠は満員です', action: '次の受付についてサポート窓口で確認する', retryable: false }
}

const fallback: ErrorCopyEntry = {
  title: '操作を完了できません',
  action: '時間をおいてから状態を再確認する',
  retryable: true
}

export function getCommercialErrorCopy(code: unknown): ErrorCopyEntry {
  return typeof code === 'string' && code in ERROR_COPY_MAP
    ? ERROR_COPY_MAP[code as keyof typeof ERROR_COPY_MAP]
    : fallback
}
