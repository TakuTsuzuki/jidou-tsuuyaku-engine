export const MINUTES_DETAIL_LEVELS = ['concise', 'standard', 'detailed'] as const

export type MinutesDetail = (typeof MINUTES_DETAIL_LEVELS)[number]

export const MINUTES_DETAIL_LABEL: Record<MinutesDetail, string> = {
  concise: '簡潔',
  standard: '標準',
  detailed: '詳細'
}

export function isMinutesDetail(value: unknown): value is MinutesDetail {
  return typeof value === 'string' && (MINUTES_DETAIL_LEVELS as readonly string[]).includes(value)
}

/** S49-2/S60-3: 表示・保存で共用する記述粒度。詳細保存には固定件数上限を置かない。 */
export function minutesDetailInstruction(detail: MinutesDetail): string {
  switch (detail) {
    case 'concise':
      return '記述粒度は簡潔。概要は1〜2行、各リストは重要度順に最大3件、各項目は1文にする。件数は上限であり、情報がなければ件数枠を埋めない。'
    case 'detailed':
      return '記述粒度は詳細。固定件数上限を設けず、背景・対立点・根拠・条件・担当・期限を、発言ログに根拠がある範囲で残す。情報がなければ項目を作らない。'
    default:
      return '記述粒度は標準。概要は2〜4行、各リストは重要度順に最大6件。主要な背景と結論が分かる1〜2文にする。件数は上限であり、情報がなければ件数枠を埋めない。'
  }
}

export function minutesDetailMaxItems(detail: MinutesDetail): number {
  if (detail === 'concise') return 3
  if (detail === 'detailed') return 12
  return 6
}

/** S60-3: 保存用詳細は会議密度に比例するため、live表示の固定上限を継承しない。 */
export function minutesDocumentMaxItems(detail: MinutesDetail): number {
  if (detail === 'concise') return 3
  if (detail === 'standard') return 12
  return Number.POSITIVE_INFINITY
}
