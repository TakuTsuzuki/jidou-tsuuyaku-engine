export interface BillingErrorCopy {
  title: string
  action: string
  retryable: boolean
}

export const SERVER_ERROR_CODES = [
  'quota_exhausted',
  'insufficient_balance',
  'unsettled_arrears',
  'consent_required',
  'not_entitled',
  'frozen',
  'stale_token',
  'grace_exhausted',
  'server_unavailable',
  'bad_request',
  'rate_limited',
  'not_found',
  'forbidden',
  'catalog_changed'
] as const

export type ServerErrorCode = (typeof SERVER_ERROR_CODES)[number]

const COPY_BY_CODE: Record<ServerErrorCode, BillingErrorCopy> = {
  quota_exhausted: {
    title: '残高が不足しています',
    action: 'チャージを確認するか、利用可能なローカル処理を利用してください。',
    retryable: false
  },
  insufficient_balance: {
    title: '残高が不足しています',
    action: 'チャージを確認するか、利用可能なローカル処理を利用してください。',
    retryable: false
  },
  unsettled_arrears: {
    title: 'お支払い状況の確認が必要です',
    action: '未収内容を確認し、支払いを完了してください。',
    retryable: false
  },
  consent_required: {
    title: '同意が必要です',
    action: '現行の文面を確認し、文面ごとに同意してください。',
    retryable: false
  },
  not_entitled: {
    title: '利用資格を確認できません',
    action: '利用資格を確認し、解決しない場合はサポートへお問い合わせください。',
    retryable: false
  },
  frozen: {
    title: 'アカウントが停止されています',
    action: '自動再試行は行わず、サポートへお問い合わせください。',
    retryable: false
  },
  stale_token: {
    title: '再ログインが必要です',
    action: '再ログインして、行おうとしていた操作へ戻ってください。',
    retryable: false
  },
  grace_exhausted: {
    title: '利用猶予を使い切りました',
    action: '残高とお支払い状況を確認してください。',
    retryable: false
  },
  server_unavailable: {
    title: 'サーバに接続できません',
    action: '会議の継続状態を確認し、時間をおいて再試行してください。',
    retryable: true
  },
  bad_request: {
    title: 'この操作を完了できません',
    action: '画面を更新してから、もう一度操作してください。',
    retryable: false
  },
  rate_limited: {
    title: 'リクエストが多すぎます',
    action: '案内された時間を待ってから再試行してください。',
    retryable: true
  },
  not_found: {
    title: '対象を確認できません',
    action: '状態を再確認してください。',
    retryable: false
  },
  forbidden: {
    title: 'この操作は許可されていません',
    action: '自動再試行は行わず、サポートへお問い合わせください。',
    retryable: false
  },
  catalog_changed: {
    title: '料金情報が更新されました',
    action: '更新後の価格と付与量を確認してから、もう一度お進みください。',
    retryable: false
  }
}

const FALLBACK_COPY: BillingErrorCopy = {
  title: '操作を完了できません',
  action: '時間をおいてから状態を再確認してください。',
  retryable: true
}

/** Maps only allowlisted codes. Raw server/provider/database detail is discarded. */
export function billingErrorCopy(code: unknown): BillingErrorCopy {
  return typeof code === 'string' && Object.hasOwn(COPY_BY_CODE, code)
    ? COPY_BY_CODE[code as ServerErrorCode]
    : FALLBACK_COPY
}
