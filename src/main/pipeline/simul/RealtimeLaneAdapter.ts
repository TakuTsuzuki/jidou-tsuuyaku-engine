import type { Lang } from '@shared/types'
import { RealtimeTranslateSession } from '../translate/realtimeSpeech'
import type {
  LiveInterpreterCallbacks,
  LiveInterpreterOptions,
  LiveInterpreterSession
} from './types'

/**
 * S16: 既存RealtimeTranslateSession(S8)をLiveInterpreterSessionへ包む薄いアダプタ。
 * errorはfatal=falseで転送する(再接続・縮退は上位の責務)。
 */
export class RealtimeLaneAdapter implements LiveInterpreterSession {
  private session: RealtimeTranslateSession

  constructor(apiKey: string, opts: LiveInterpreterOptions, cb: LiveInterpreterCallbacks) {
    this.session = new RealtimeTranslateSession(apiKey, opts.targetLang, {
      onEvent: (ev) => {
        switch (ev.kind) {
          case 'audio':
            cb.onEvent({ kind: 'audio', pcm: ev.pcm })
            break
          case 'inputTranscript':
            cb.onEvent({ kind: 'inputTranscript', delta: ev.delta })
            break
          case 'outputTranscript':
            cb.onEvent({ kind: 'outputTranscript', delta: ev.delta })
            break
          case 'error':
            cb.onEvent({ kind: 'error', message: ev.message, fatal: false })
            break
        }
      }
    })
  }

  sendAudio(frame: ArrayBuffer): void {
    this.session.sendAudio(frame)
  }

  setTargetLang(lang: Lang): void {
    this.session.setTargetLang(lang)
  }

  /** S8-6v2: translationsエンドポイントは文脈注入不可のためno-op */
  updateContext(_context: string): void {}

  close(): void {
    this.session.close()
  }
}
