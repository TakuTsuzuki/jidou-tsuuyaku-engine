import { uiText } from '@shared/uiLanguage'
import type { AppStatus, UiLanguage } from './types'
import { boostSelected, effectiveProcessingMode, processingPresentation } from './processingState'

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

const isLocalWhisper = (engine: string): boolean => /whisper/iu.test(engine)
const isOpenAiRealtime = (engine: string): boolean => /openai.*realtime|realtime.*transcription/iu.test(engine)

/**
 * 設定値や導入済みassetではなく、選択中の処理モードと実provider状態から診断表示を作る。
 * cloudとlocalの説明をUI側で個別に組み立てないための単一境界。
 */
export function audioRuntimeSummary(status: AppStatus | null, language: UiLanguage = 'ja'): AudioRuntimeSummary {
  const t = uiText.bind(null, language)
  const mode = status ? effectiveProcessingMode(status.processingState) : 'local'
  const listening = status?.listening === true
  const engine = status?.sttEngine ?? '-'

  if (status?.processingState.kind === 'boost_degraded') {
    const processing = processingPresentation(status.processingState, language)
    const note = `${processing.status}。${processing.boostDetail}`
    return {
      stt: {
        state: 'degraded',
        title: isLocalWhisper(engine) ? engine : t('ローカルWhisper', 'On-device Whisper'),
        note
      },
      translation: {
        state: 'degraded',
        title: t("macOS内蔵AI（Cloud縮退中）", "Built-in macOS AI (Cloud paused)"),
        note
      }
    }
  }

  if (mode === 'cloud') {
    const cloudAvailable = status ? boostSelected(status.processingState) : false
    const stt = listening && isLocalWhisper(engine)
      ? {
          state: 'degraded' as const,
          title: t("ローカルWhisper（{0}）", "On-device Whisper ({0})", { 0: engine }),
          note: t('クラウド音声認識へ接続できなかったため、ローカルWhisperへ縮退中です。', 'Cloud speech recognition is unavailable, so the app is using on-device Whisper.')
        }
      : listening && status?.sttReady && isOpenAiRealtime(engine)
        ? {
            state: 'ready' as const,
            title: engine,
            note: t('現在使用中のクラウド音声認識です。', 'Cloud speech recognition is currently active.')
          }
        : cloudAvailable
          ? {
              state: 'standby' as const,
              title: 'OpenAI Realtime transcription',
              note: t('会議開始時に接続します。接続できない場合のみローカルWhisperで継続します。', 'Connects when the meeting starts. If it cannot connect, the meeting continues with on-device Whisper.')
            }
          : {
              state: 'degraded' as const,
              title: t('ローカルWhisper', 'On-device Whisper'),
              note: t('クラウド接続が利用できないため、ローカル音声認識で継続します。', 'Cloud access is unavailable, so speech recognition continues on-device.')
            }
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
    stt: {
      state: status?.listening && status.sttReady ? 'ready' : 'standby',
      title: isLocalWhisper(engine) ? engine : t('ローカルWhisper', 'On-device Whisper'),
      note: t('端末内で音声認識します。', 'Speech recognition runs on this Mac.')
    },
    translation: {
      state: status?.translatorReady ? 'ready' : 'unavailable',
      title: t('macOS内蔵AI', 'Built-in macOS AI'),
      note: status?.translatorReady
        ? t('翻訳・議事録を端末内で処理します。', 'Translation and minutes are processed on this Mac.')
        : t('ローカル翻訳を利用できません。', 'On-device translation is unavailable.')
    }
  }
}
