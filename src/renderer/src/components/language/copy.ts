import type { LanguageMode } from '@shared/languageProfile'

export const LANGUAGE_MODE_LABEL: Record<LanguageMode, string> = {
  listen: '文字起こし・翻訳',
  consecutive: '逐次通訳',
  simultaneous: '同時通訳'
}

export const SAME_LANGUAGE_COPY = '自分と相手には別の言語を選んでください。'
export const HEADER_LANGUAGE_CHANGE_ERROR_COPY = '最新の状態を確認できなかったため、元の言語設定に戻しました。もう一度お試しください。'
export const BUSINESS_VERIFIED_COPY = '✓ ビジネス品質確認済み'
export const AVAILABLE_COPY = '利用可能'
export const UNAVAILABLE_COPY = '現在利用できません'
