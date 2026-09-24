import { config } from '../../../src/main/config'
import { probeAppleSpeechReadiness } from '../../../src/main/pipeline/stt/appleSpeech'
import type { Lang } from '../../../src/shared/types'

/**
 * E2E の事前確認: 製品の認識経路(Apple SpeechAnalyzer=S62-1)の言語資産が端末に入っていること。
 * 旧事前確認は Whisper モデル(ggml-large-v3-turbo.bin)を必須にしていたが、Whisper は製品の経路外で
 * `setup:models` も取得しない(S32-5)ため、まっさらな端末では E2E が事前確認で必ず止まっていた(監査 2026-09-24)。
 */
export async function requireAppleSpeech(languages: readonly Lang[]): Promise<void> {
  for (const language of languages) {
    const readiness = await probeAppleSpeechReadiness({ ...config.appleStt, isPackaged: false }, language, { force: true })
    if (readiness !== 'installed') {
      throw new Error(`Apple Speech の ${language} 資産が使えません(${readiness})。アプリの言語セットアップで導入してください`)
    }
    console.log(`[preflight] Apple Speech ${language} ✅`)
  }
}
