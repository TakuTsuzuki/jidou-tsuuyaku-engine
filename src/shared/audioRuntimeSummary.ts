import { uiText } from '@shared/uiLanguage'
import type { AppStatus, UiLanguage } from './types'
import { effectiveProcessingMode, processingPresentation } from './processingState'

export type RuntimeSummaryState = 'ready' | 'standby' | 'degraded' | 'unavailable'

export interface RuntimeSummaryItem {
  state: RuntimeSummaryState
  title: string
  note: string
}

export interface AudioRuntimeSummary {
  stt: RuntimeSummaryItem
  translation: RuntimeSummaryItem
}

/**
 * 設定値や導入済みassetではなく、選択中の処理モードと実provider状態から診断表示を作る。
 * cloudとlocalの説明をUI側で個別に組み立てないための単一境界。
 */
export function audioRuntimeSummary(status: AppStatus | null, language: UiLanguage = 'ja'): AudioRuntimeSummary {
  const t = uiText.bind(null, language)
  const mode = status ? effectiveProcessingMode(status.processingState) : 'local'
  const listening = status?.listening === true
  const stt: RuntimeSummaryItem = {
    state: listening ? (status?.sttReady ? 'ready' : 'unavailable') : 'standby',
    title: 'Apple SpeechAnalyzer',
    note: t('端末内で音声認識します。', 'Speech recognition runs on this Mac.')
  }

  if (status?.processingState.kind === 'boost_degraded') {
    const processing = processingPresentation(status.processingState, language)
    const note = `${processing.status}。${processing.boostDetail}`
    return {
      stt,
      translation: {
        state: 'degraded',
        title: t("macOS内蔵AI（Cloud縮退中）", "Built-in macOS AI (Cloud paused)"),
        note
      }
    }
  }

  if (mode === 'cloud') {
    return {
      stt,
      translation: {
        state: status?.translatorReady ? 'ready' : 'unavailable',
        title: t('クラウド（ハイパフォーマンス）', 'Cloud (high performance)'),
        note: status?.translatorReady
          ? t('翻訳・議事録に使用します。', 'Used for translation and minutes.')
          : t('クラウド翻訳を利用できません。', 'Cloud translation is unavailable.')
      }
    }
  }

  return {
    stt,
    translation: {
      state: status?.translatorReady ? 'ready' : 'unavailable',
      title: t('macOS内蔵AI', 'Built-in macOS AI'),
      note: status?.translatorReady
        ? t('翻訳・議事録を端末内で処理します。', 'Translation and minutes are processed on this Mac.')
        : t('ローカル翻訳を利用できません。', 'On-device translation is unavailable.')
    }
  }
}
