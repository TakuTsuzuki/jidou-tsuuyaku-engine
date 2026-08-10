// S21-9: local TTS試聴ベンチ — Apple AVSpeech vs Kokoro-82M vs say
// 各言語×各エンジンの合成時間を計測し、試聴用WAVを /tmp/jido-tts-bench/ に保存する。
// Apple声の品質はprobe結果を表示(enhanced未満は製品ルータでは不採用=参考出力)。
// 実行: npx tsx scripts/experiments/tts-bench-apple.ts
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { AppleTts, probeAppleVoice } from '../../src/main/pipeline/tts/appleTts'
import { createKokoroTts, kokoroModelReady } from '../../src/main/pipeline/tts/kokoro'
import { SayTts } from '../../src/main/pipeline/tts/say'
import type { TtsProvider } from '../../src/main/pipeline/tts/TtsProvider'
import type { Lang } from '../../src/shared/types'
import { config } from '../../src/main/config'

const OUT = '/tmp/jido-tts-bench'
const PHRASES: Array<{ lang: Lang; text: string }> = [
  { lang: 'ja', text: '来週の金曜日に予算のレビューを行います。詳細は資料をご確認ください。' },
  { lang: 'en', text: 'The quarterly budget review is scheduled for next Friday. Please check the materials.' },
  { lang: 'zh', text: '我们下周五进行预算审查。请查看相关资料。' }
]

async function main(): Promise<void> {
  mkdirSync(OUT, { recursive: true })
  const engines: Array<[string, TtsProvider]> = [['apple', new AppleTts(config.appleTts)]]
  if (kokoroModelReady()) engines.push(['kokoro', createKokoroTts()])
  engines.push(['say', new SayTts()])

  for (const { lang } of PHRASES) {
    const voice = await probeAppleVoice(config.appleTts, lang)
    console.log(`[voice ${lang}] ${voice ? `${voice.name} (${voice.quality})` : 'なし'}`)
  }

  for (const { lang, text } of PHRASES) {
    for (const [label, engine] of engines) {
      const started = Date.now()
      try {
        const wav = await engine.synthesize(text, { lang })
        const ms = Date.now() - started
        const path = join(OUT, `${lang}-${label}.wav`)
        writeFileSync(path, wav)
        console.log(`${lang}\t${label}\t${ms}ms\t${path}`)
      } catch (err) {
        console.log(`${lang}\t${label}\tERROR: ${(err as Error).message}`)
      }
    }
  }
  console.log(`\n試聴: open ${OUT}`)
  process.exit(0)
}
void main()
