import type { AppStatus } from './types'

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
export function audioRuntimeSummary(status: AppStatus | null): AudioRuntimeSummary {
  const mode = status?.processingMode ?? 'cloud'
  const listening = status?.listening === true
  const engine = status?.sttEngine ?? '-'

  if (mode === 'cloud') {
    const cloudAvailable = status?.cloudActive !== false
    const stt = listening && isLocalWhisper(engine)
      ? {
          state: 'degraded' as const,
          title: `ローカルWhisper（${engine}）`,
          note: 'クラウド音声認識へ接続できなかったため、ローカルWhisperへ縮退中です。'
        }
      : listening && status?.sttReady && isOpenAiRealtime(engine)
        ? {
            state: 'ready' as const,
            title: engine,
            note: '現在使用中のクラウド音声認識です。'
          }
        : cloudAvailable
          ? {
              state: 'standby' as const,
              title: 'OpenAI Realtime transcription',
              note: '会議開始時に接続します。接続できない場合のみローカルWhisperで継続します。'
            }
          : {
              state: 'degraded' as const,
              title: 'ローカルWhisper',
              note: 'クラウド接続が利用できないため、ローカル音声認識で継続します。'
            }
    return {
      stt,
      translation: {
        state: status?.translatorReady ? 'ready' : 'unavailable',
        title: 'クラウド（ハイパフォーマンス）',
        note: status?.translatorReady ? '翻訳・議事録に使用します。' : 'クラウド翻訳を利用できません。'
      }
    }
  }

  return {
    stt: {
      state: status?.listening && status.sttReady ? 'ready' : 'standby',
      title: isLocalWhisper(engine) ? engine : 'ローカルWhisper',
      note: '端末内で音声認識します。'
    },
    translation: {
      state: status?.translatorReady ? 'ready' : 'unavailable',
      title: 'macOS内蔵AI',
      note: status?.translatorReady ? '翻訳・議事録を端末内で処理します。' : 'ローカル翻訳を利用できません。'
    }
  }
}
