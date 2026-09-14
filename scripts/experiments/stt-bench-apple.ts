import { whisperConfig } from '../../experimental/whisper/config'
// retired: Apple STT撤去(2026-08-14 S32-3)。実声A/Bベンチでクラウド>whisper>Apple
// (Appleは最下位+幻覚傾向)というユーザー決定により、appleSpeech.ts/stt-apple.swiftは
// 撤去済み。このスクリプトは import 先が消えているため実行できない(ベンチ手法と
// 当時の計測条件の史料として残置)。クラウドSTTの疎通は openai-stt-smoke.ts を使う。
//
// S27-6: STTエンジンA/Bベンチ — Apple SpeechAnalyzer vs ローカルwhisper.cpp
// 既存E2Eフィクスチャ(ja/en/zh)でCER・初回partial・final到達msを比較する。
// whisperはベンチ専用ポート(18178/18179)で起動し、実アプリ・E2Eと衝突しない。
// 実行: npx tsx scripts/experiments/stt-bench-apple.ts
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { AppleSpeechStt } from '../../src/main/pipeline/stt/appleSpeech'
import { LocalWhisperStt } from '../../experimental/whisper/localWhisper'
import type { SttProvider } from '../../src/main/pipeline/stt/SttProvider'
import { stopAllServers } from '../../experimental/whisper/serverPool'
import { config } from '../../src/main/config'
import { cer } from '../../src/shared/textMetrics'

interface Fixture {
  lang: 'ja' | 'en' | 'zh'
  wav: string
  reference: string
}

const FIXTURES: Fixture[] = [
  { lang: 'en', wav: 'seq-en.wav', reference: 'The quarterly budget review is scheduled for next Friday' },
  { lang: 'ja', wav: 'seq-ja.wav', reference: '来週の金曜日に予算のレビューを行います' },
  { lang: 'zh', wav: 'seq-zh.wav', reference: '我们下周五进行预算审查' },
  { lang: 'ja', wav: 'ja2.wav', reference: '明日の午前中に契約の条件を確認します' },
  { lang: 'en', wav: 'en2.wav', reference: 'The contract terms will be confirmed tomorrow morning' }
]

interface RunResult {
  finalText: string
  cerValue: number
  firstPartialMs: number | null
  finalMs: number | null
}

async function runOnce(provider: SttProvider, fixture: Fixture): Promise<RunResult> {
  const pcm = readFileSync(join(__dirname, '../e2e/fixtures', fixture.wav)).subarray(44)
  const started = Date.now()
  let firstPartialMs: number | null = null
  let finalMs: number | null = null
  let finalText = ''
  let resolveDone: () => void
  const done = new Promise<void>((resolve) => (resolveDone = resolve))

  const session = await provider.start({
    language: fixture.lang,
    sampleRate: 16000,
    channel: 'remote',
    onEvent: (e) => {
      if (!e.isFinal && firstPartialMs === null) firstPartialMs = Date.now() - started
      if (e.isFinal) {
        finalText += e.text
        finalMs = Date.now() - started
        resolveDone()
      }
    },
    onError: (err) => {
      console.error(`  [${provider.name}] error: ${err.message}`)
      resolveDone()
    }
  })

  // 実時間ペースで供給(100msチャンク)し、供給完了後にflush
  for (let offset = 0; offset < pcm.length; offset += 3200) {
    session.sendAudio(pcm.subarray(offset, offset + 3200))
    await new Promise((r) => setTimeout(r, 95))
  }
  session.flush?.()
  await Promise.race([done, new Promise((r) => setTimeout(r, 15_000))])
  await session.close()
  return { finalText, cerValue: cer(fixture.reference, finalText), firstPartialMs, finalMs }
}

async function main(): Promise<void> {
  const apple = new AppleSpeechStt(config.appleStt)
  const whisper = new LocalWhisperStt({
    ...whisperConfig,
    ports: { remote: 18178, my: 18179 }
  })

  const rows: string[] = []
  for (const fixture of FIXTURES) {
    console.log(`\n=== ${fixture.wav} (${fixture.lang}) ===`)
    for (const [label, provider] of [
      ['apple', apple],
      ['whisper', whisper]
    ] as const) {
      const result = await runOnce(provider, fixture)
      const line =
        `${fixture.wav}\t${fixture.lang}\t${label}\t` +
        `CER=${(result.cerValue * 100).toFixed(1)}%\t` +
        `p1=${result.firstPartialMs ?? '-'}ms\tfinal=${result.finalMs ?? '-'}ms\t` +
        `"${result.finalText}"`
      console.log('  ' + line)
      rows.push(line)
    }
  }

  console.log('\n=== summary (tsv) ===')
  for (const row of rows) console.log(row)
  stopAllServers()
  process.exit(0)
}

void main()
