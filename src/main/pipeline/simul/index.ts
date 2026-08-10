import type { Llm } from '../llm'
import type { ProcessingMode } from '@shared/types'
import { stripThinkStream } from '../llm'
import { config } from '../../config'
import { LocalWhisperStt } from '../stt/localWhisper'
import type { SttProvider } from '../stt/SttProvider'
import type { StreamingTtsProvider } from '../tts/StreamingTtsProvider'
import { CartesiaStreamTts } from '../tts/cartesia'
import { OpenAiStreamTts } from '../tts/openaiStream'
import { createKokoroTts, kokoroModelReady } from '../tts/kokoro'
import { SayStreamTts } from '../tts/sayStream'
import { RealtimeLaneAdapter } from './RealtimeLaneAdapter'
import { SimulSession } from './SimulSession'
import type { TranslateFn } from './IncrementalTranslator'
import type {
  LiveEngineKind,
  LiveInterpreterCallbacks,
  LiveInterpreterOptions,
  LiveInterpreterSession
} from './types'

export type {
  LiveEngineKind,
  LiveInterpreterCallbacks,
  LiveInterpreterEvent,
  LiveInterpreterOptions,
  LiveInterpreterSession
} from './types'

/**
 * S16: config.speak.liveEngine('auto')の解決。既定はrealtime優先
 * (OpenAIキーがあればrealtime、なければ自前simul=ローカルLLMでも動く)。
 */
export function resolveLiveEngine(
  pref: 'auto' | 'simul' | 'realtime',
  avail: { hasOpenAiKey: boolean; hasLlm: boolean; localMode: boolean }
): LiveEngineKind {
  if (avail.localMode) {
    if (pref !== 'simul') console.log('[live] localモードのためsimulエンジンを使用します')
    return 'simul'
  }
  if (pref !== 'auto') return pref
  return avail.hasOpenAiKey ? 'realtime' : 'simul'
}

/** simul用TTSの解決: cartesia(キーあり)>openai。失敗時の縮退は上位 */
export function createStreamingTts(
  pref: 'auto' | 'cartesia' | 'openai' = config.speak.simul.tts.provider,
  mode: ProcessingMode = 'cloud'
): StreamingTtsProvider {
  if (mode === 'local') {
    return kokoroModelReady() ? new SayStreamTts(createKokoroTts()) : new SayStreamTts()
  }
  if (pref === 'cartesia' || (pref === 'auto' && process.env.CARTESIA_API_KEY)) {
    return new CartesiaStreamTts()
  }
  return new OpenAiStreamTts()
}

/** LlmインターフェースからTranslateFnを作る(ローカルthinkingモデルは<think>除去 S2-4) */
export function llmTranslateFn(llm: Llm): TranslateFn {
  return async function* (system: string, user: string): AsyncIterable<string> {
    const stream = await llm.client.chat.completions.create({
      model: llm.fastModel,
      stream: true,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user }
      ]
    })
    async function* deltas(): AsyncIterable<string> {
      for await (const chunk of stream) {
        const delta = chunk.choices[0]?.delta?.content
        if (delta) yield delta
      }
    }
    yield* llm.local ? stripThinkStream(deltas()) : deltas()
  }
}

export interface LiveInterpreterDeps {
  /** realtimeレーン用(kind='realtime'で必須) */
  openAiApiKey?: string
  /** simulレーンの翻訳LLM(kind='simul'で必須) */
  llm?: Llm | null
  /** テスト差替用。省略時はLocalWhisperStt(config.localWhisper+config.speak.simul.stt) */
  stt?: SttProvider
  /** テスト差替用。省略時はconfig.speak.simul.tts.providerで解決 */
  tts?: StreamingTtsProvider
  /** S20: local時にKokoro優先・say縮退のstreamを選ぶ。 */
  processingMode?: ProcessingMode
}

/**
 * S16: liveエンジンのファクトリ(speak.tsの唯一の入口)。
 *
 * 使用例(統合側):
 *   const kind = resolveLiveEngine(config.speak.liveEngine,
 *     { hasOpenAiKey, hasLlm: !!llm, localMode })
 *   const session = createLiveInterpreter(kind, { openAiApiKey, llm },
 *     { targetLang, context }, { onEvent: (ev) => ... })
 */
export function createLiveInterpreter(
  kind: LiveEngineKind,
  deps: LiveInterpreterDeps,
  opts: LiveInterpreterOptions,
  cb: LiveInterpreterCallbacks
): LiveInterpreterSession {
  if (kind === 'realtime') {
    const apiKey = deps.openAiApiKey ?? process.env.OPENAI_API_KEY
    if (!apiKey) throw new Error('realtimeエンジンにはOpenAIキーが必要です')
    return new RealtimeLaneAdapter(apiKey, opts, cb)
  }

  if (!deps.llm) throw new Error('simulエンジンには翻訳LLMが必要です(OpenAIまたはOllama)')
  const simul = config.speak.simul
  const tts = deps.tts ?? createStreamingTts(config.speak.simul.tts.provider, deps.processingMode)
  return new SimulSession(
    {
      stt:
        deps.stt ??
        new LocalWhisperStt({ ...config.localWhisper, ...simul.stt }),
      translate: llmTranslateFn(deps.llm),
      tts,
      // configのvoiceはOpenAI用。Cartesia/sayは各実装の言語別voiceを使う。
      ttsVoice:
        tts.name === 'openai-stream' ? (opts.voice ?? simul.tts.voice) : undefined
    },
    { commit: simul.commit, translate: simul.translate, tts: simul.tts },
    opts,
    cb
  )
}
