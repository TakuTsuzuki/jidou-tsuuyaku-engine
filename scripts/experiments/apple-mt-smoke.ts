// S27-7結合スモーク: AppleTranslator(常駐serve+id相関)の実機確認
import { AppleTranslator, probeApplePair } from '../../src/main/pipeline/translate/appleMt'
import { config } from '../../src/main/config'

async function main(): Promise<void> {
  console.log('[probe ja->en]', await probeApplePair(config.appleMt, 'ja', 'en'))
  const translator = new AppleTranslator(config.appleMt)
  for (const [source, target, text] of [
    ['ja', 'en', '来週の金曜日に予算のレビューを行います。'],
    ['en', 'ja', 'The contract terms will be confirmed tomorrow morning.'],
    ['zh', 'ja', '我们下周五进行预算审查。']
  ] as const) {
    let out = ''
    for await (const chunk of translator.translateStream({
      text, targetLang: target, sourceLang: source, mode: 'subtitle', context: ''
    })) out += chunk
    console.log(`${source}->${target}: ${out}`)
  }
  translator.dispose()
  process.exit(0)
}
void main()
