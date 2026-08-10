/**
 * S20-8: Kokoro ja/zh/en voiceとmacOS sayの比較用WAVを生成する。
 * モデル資産を使う実推論なので、PMが `npm run sample:kokoro` で実行する。
 */
import { constants } from 'node:fs'
import { access, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Lang } from '../src/shared/types'
import { config } from '../src/main/config'
import { appRoot } from '../src/main/paths'
import { KokoroTts } from '../src/main/pipeline/tts/kokoro/KokoroTts'
import { SayTts } from '../src/main/pipeline/tts/say'
import type { TtsOptions, TtsProvider } from '../src/main/pipeline/tts/TtsProvider'

const TEXT: Record<Lang, string> = {
  ja: '次回のミーティングは2026年8月12日の午後3時です。今日の共同プロジェクトと長期計画について確認しましょう。',
  zh: '下次会议定于2026年8月12日下午3点。请确认共同项目的最新进展和长期计划。',
  en: "Our next meeting is at 3:00 p.m. on August 12, 2026. Let's review the joint project and long-term plan."
}

const KOKORO_VOICES = [
  { lang: 'ja', voice: 'jf_alpha' },
  { lang: 'ja', voice: 'jm_kumo' },
  { lang: 'zh', voice: 'zf_xiaoxiao' },
  { lang: 'zh', voice: 'zm_yunjian' },
  { lang: 'en', voice: 'af_heart' }
] as const

const SAY_VOICES = [
  { lang: 'ja', voice: 'Kyoko' },
  { lang: 'zh', voice: 'Tingting' },
  { lang: 'en', voice: 'Samantha' }
] as const

/** Kokoro失敗時にsay音声をKokoroサンプルとして誤保存しないための実測専用境界。 */
class SampleFallbackDisabled implements TtsProvider {
  readonly name = 'sample-fallback-disabled'

  async synthesize(_text: string, _opts?: TtsOptions): Promise<Buffer> {
    throw new Error('Kokoroの実推論に失敗しました（サンプル生成ではsay縮退を無効化しています）')
  }

  cancel(): void {}
}

async function synthesizeAndSave(
  provider: TtsProvider,
  lang: Lang,
  voice: string,
  outputPath: string
): Promise<void> {
  const started = performance.now()
  const wav = await provider.synthesize(TEXT[lang], { lang, voiceId: voice })
  const elapsedMs = performance.now() - started
  if (wav.length === 0) throw new Error(`${provider.name}/${voice} のWAVが空です`)
  await writeFile(outputPath, wav)
  console.log(`${outputPath}: ${elapsedMs.toFixed(1)}ms (${wav.length} bytes)`)
}

async function main(): Promise<void> {
  const outputDir = join(appRoot, 'data/tts-samples')
  const requiredAssets = [
    config.kokoro.modelPath,
    config.kokoro.vocabPath,
    ...KOKORO_VOICES.map(({ voice }) => join(config.kokoro.voicesDir, `${voice}.bin`))
  ]
  for (const path of requiredAssets) {
    await access(path, constants.R_OK).catch(() => {
      throw new Error(`Kokoro資産を読み込めません: ${path}`)
    })
  }

  await mkdir(outputDir, { recursive: true })
  const kokoro = new KokoroTts(config.kokoro, { fallback: new SampleFallbackDisabled() })
  const say = new SayTts()

  for (const { lang, voice } of KOKORO_VOICES) {
    await synthesizeAndSave(kokoro, lang, voice, join(outputDir, `kokoro-${lang}-${voice}.wav`))
  }
  for (const { lang, voice } of SAY_VOICES) {
    await synthesizeAndSave(say, lang, voice, join(outputDir, `say-${lang}-${voice}.wav`))
  }
}

void main().catch((error) => {
  console.error(`Kokoroサンプル生成に失敗しました: ${(error as Error).message}`)
  process.exitCode = 1
})
