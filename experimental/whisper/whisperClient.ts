import { normalizeLang } from '@shared/langs'
import type { WhisperChannel, WhisperPoolConfig } from './serverPool'
import { ensureServer as ensureWhisperServer } from './serverPool'

export interface WhisperInferResult {
  text: string
  lang?: string
}

/** S1-4: whisperの生レスポンスを正規化済みproviderイベントへ写像する境界。 */
export function mapWhisperResponse(json: {
  text?: string
  language?: string
}): WhisperInferResult {
  return {
    text: json.text ?? '',
    lang: normalizeLang(json.language)
  }
}

/**
 * whisper-serverへの1回のWAV推論。サーバー死亡時はチャンネルのサーバーを
 * 自動再起動して1回だけリトライする(S1-5)。
 * languageは'auto'含め必ず明示送信する(省略するとwhisper-serverはenに固定される)。
 */
export async function inferWav(
  cfg: WhisperPoolConfig,
  channel: WhisperChannel,
  wav: Uint8Array,
  language: string
): Promise<WhisperInferResult> {
  const port = cfg.ports[channel]
  const post = async (): Promise<Response> => {
    const form = new FormData()
    form.append('file', new Blob([wav as unknown as BlobPart], { type: 'audio/wav' }), 'audio.wav')
    // Keep the recognized language, but avoid an unused second encode for response probabilities.
    form.append('response_format', 'verbose_json')
    form.append('no_language_probabilities', 'true')
    form.append('temperature', '0')
    // Preserve recovery from failed/repetitive decoding; disabling it corrupted retained audio.
    form.append('temperature_inc', '0.2')
    form.append('language', language)
    return fetch(`http://127.0.0.1:${port}/inference`, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(cfg.inferenceTimeoutMs)
    })
  }

  const startedAt = Date.now()
  let res: Response
  try {
    res = await post()
  } catch {
    await ensureWhisperServer(cfg, channel)
    res = await post()
  }
  if (process.env.JIDO_E2E === '1') {
    console.log(`[dbg] whisper ${channel}:${port} ${Date.now() - startedAt}ms bytes=${wav.byteLength}`)
  }
  if (!res.ok) throw new Error(`whisper-server ${res.status}: ${await res.text()}`)
  const json = (await res.json()) as { text?: string; language?: string }
  return mapWhisperResponse(json)
}
