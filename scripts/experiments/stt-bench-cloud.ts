import { whisperConfig } from '../../experimental/whisper/config'
// STTエンジン品質比較ベンチ — ローカル(whisper.cpp / Apple SpeechAnalyzer)vs クラウド(OpenAI)
// クラウドSTTを品質最優先の主経路にし失敗時ローカル縮退する構成の判断材料として、
// CER・初回partial ms・final到達msを実測する(雛形: stt-bench-apple.ts / S27-6)。
//
// - whisperはベンチ専用ポート(18178/18179)で起動し、実アプリ・E2Eと衝突しない
// - OpenAIはRESTのaudio/transcriptionsへWAVをPOSTするバッチ方式。partialは無いので
//   firstPartialMs=N/A、finalMs=リクエスト往復時間(注: ストリーミング系のfinalMsは
//   実時間ペースの音声供給時間≒音声長を含むため、絶対値の直接比較は不可)
// - CORE-4: クラウド呼び出しにも language を必ず明示する
// - CORE-5: 非既定ペア=zhフィクスチャ(seq-zh.wav)を含む
// - APIキー: 環境変数 OPENAI_API_KEY > リポジトリ直下 .env(アプリと同じ dotenv 経路。
//   dotenvは既存の環境変数を上書きしない)> アプリのGUI設定(userData/settings.json。
//   アプリ本体は settings.ts の applyToEnv で GUI設定 > .env の優先だが、ベンチは
//   「環境変数があればそれ」を最優先にする)。キーの値は一切出力しない
//
// 実行: npx tsx scripts/experiments/stt-bench-cloud.ts
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { config as loadDotenv } from 'dotenv'
import { LocalWhisperStt } from '../../experimental/whisper/localWhisper'
import type { SttProvider } from '../../src/main/pipeline/stt/SttProvider'
import { stopAllServers } from '../../experimental/whisper/serverPool'
import { config } from '../../src/main/config'
import { cer } from '../../src/shared/textMetrics'

// アプリ(src/main/index.ts)と同じ dotenv フォールバック。実環境変数が優先される
loadDotenv({ path: join(__dirname, '../../.env'), quiet: true })

// アプリのGUI設定フォールバック(settings.ts: userData/settings.json の openaiApiKey →
// OPENAI_API_KEY)。Electron外なので userData パスを直接解決する
if (!process.env.OPENAI_API_KEY?.trim()) {
  try {
    const settingsPath = join(
      homedir(),
      'Library/Application Support/自動通訳くん/settings.json'
    )
    const s = JSON.parse(readFileSync(settingsPath, 'utf8')) as { openaiApiKey?: string }
    if (typeof s.openaiApiKey === 'string' && s.openaiApiKey.trim()) {
      process.env.OPENAI_API_KEY = s.openaiApiKey.trim()
    }
  } catch {
    // GUI設定が無ければクラウド列をスキップ理由つきで残す
  }
}

const FIXTURE_DIR = join(__dirname, '../e2e/fixtures')
const REPORT_PATH =
  '/private/tmp/claude-501/-Users-taku--------engine/cb3179d4-6a3e-45fb-8099-34f05f4d820b/scratchpad/stt-bench-report.md'
const RUNS = 2 // ばらつき確認のため各エンジン×フィクスチャ2回

interface Fixture {
  lang: 'ja' | 'en' | 'zh'
  wav: string
  reference: string
}

// 雛形(stt-bench-apple.ts)と同じフィクスチャ・同じ正解文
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
  error?: string
}

interface EngineDef {
  label: string
  kind: 'streaming' | 'cloud'
  /** 起動不可などでスキップする場合の理由(実行前判定) */
  skipReason?: string
  run: (fixture: Fixture) => Promise<RunResult>
}

// ---- ストリーミング系(雛形と同一の実行方法) ----------------------------

async function runStreaming(provider: SttProvider, fixture: Fixture): Promise<RunResult> {
  const pcm = readFileSync(join(FIXTURE_DIR, fixture.wav)).subarray(44)
  const started = Date.now()
  let firstPartialMs: number | null = null
  let finalMs: number | null = null
  let finalText = ''
  let errorMsg: string | undefined
  let resolveDone: () => void
  const done = new Promise<void>((resolve) => (resolveDone = resolve))

  const session = await provider.start({
    language: fixture.lang, // CORE-4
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
      errorMsg = err.message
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
  return {
    finalText,
    cerValue: cer(fixture.reference, finalText),
    firstPartialMs,
    finalMs,
    error: errorMsg
  }
}

// ---- クラウド系(OpenAI audio/transcriptions、バッチ) --------------------

async function runOpenAi(model: string, fixture: Fixture): Promise<RunResult> {
  const apiKey = process.env.OPENAI_API_KEY
  if (!apiKey) throw new Error('OPENAI_API_KEY not set')
  const wav = readFileSync(join(FIXTURE_DIR, fixture.wav))
  const form = new FormData()
  form.append('file', new Blob([wav], { type: 'audio/wav' }), fixture.wav)
  form.append('model', model)
  form.append('language', fixture.lang) // CORE-4: 省略するとen寄りの幻覚が出る
  form.append('response_format', 'json')

  const started = Date.now()
  const res = await fetch('https://api.openai.com/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
    signal: AbortSignal.timeout(60_000)
  })
  const finalMs = Date.now() - started
  if (!res.ok) {
    const body = (await res.text()).slice(0, 300)
    return {
      finalText: '',
      cerValue: 1,
      firstPartialMs: null,
      finalMs,
      error: `HTTP ${res.status}: ${body}`
    }
  }
  const json = (await res.json()) as { text?: string }
  const finalText = (json.text ?? '').trim()
  return { finalText, cerValue: cer(fixture.reference, finalText), firstPartialMs: null, finalMs }
}

// ---- 表出力 ----------------------------------------------------------------

function fmtCer(v: number): string {
  return `${(v * 100).toFixed(1)}%`
}

function fmtMs(v: number | null): string {
  return v === null ? 'N/A' : `${v}`
}

function escapeCell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\n/g, ' ') || '(空)'
}

function wavDurationSec(wav: string): number {
  const bytes = readFileSync(join(FIXTURE_DIR, wav)).length - 44
  return bytes / (16000 * 2)
}

async function main(): Promise<void> {
  const engines: EngineDef[] = []

  // 1. ローカル whisper.cpp(ベンチ専用ポート)
  const whisper = new LocalWhisperStt({
    ...whisperConfig,
    ports: { remote: 18178, my: 18179 }
  })
  engines.push({
    label: 'whisper.cpp (local)',
    kind: 'streaming',
    run: (f) => runStreaming(whisper, f)
  })

  // 2. Apple SpeechAnalyzer: retired(S32-3でSTT実装ごと撤去 2026-08-14)。
  //    撤去判断の根拠になった実測値は本ベンチ実行当時のレポート
  //    (フィクスチャCER 1.8%で4エンジン中最下位+zhでフィラー付加の幻覚)を参照
  engines.push({
    label: 'Apple SpeechAnalyzer',
    kind: 'streaming',
    skipReason: 'retired: S32-3でApple STTを撤去(2026-08-14)',
    run: () => Promise.reject(new Error('retired'))
  })

  // 3./4. OpenAIクラウド(キー未設定なら列ごとスキップ)
  const hasKey = Boolean(process.env.OPENAI_API_KEY?.trim())
  for (const model of ['gpt-4o-transcribe', 'gpt-4o-mini-transcribe']) {
    engines.push({
      label: model,
      kind: 'cloud',
      skipReason: hasKey ? undefined : 'OPENAI_API_KEY 未設定(.env・GUI設定にも無し)',
      run: (f) => runOpenAi(model, f)
    })
  }

  // 実行: fixture × engine × RUNS
  const results = new Map<string, RunResult[]>() // key = `${wav}::${label}`
  for (const fixture of FIXTURES) {
    console.log(`\n=== ${fixture.wav} (${fixture.lang}, ${wavDurationSec(fixture.wav).toFixed(1)}s) ===`)
    for (const engine of engines) {
      const key = `${fixture.wav}::${engine.label}`
      if (engine.skipReason) {
        results.set(key, [])
        console.log(`  [${engine.label}] skip: ${engine.skipReason}`)
        continue
      }
      const runs: RunResult[] = []
      for (let i = 0; i < RUNS; i++) {
        try {
          const r = await engine.run(fixture)
          runs.push(r)
          console.log(
            `  [${engine.label}] run${i + 1}: CER=${fmtCer(r.cerValue)} ` +
              `p1=${fmtMs(r.firstPartialMs)}ms final=${fmtMs(r.finalMs)}ms ` +
              `${r.error ? `error=${r.error} ` : ''}"${r.finalText}"`
          )
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          runs.push({ finalText: '', cerValue: 1, firstPartialMs: null, finalMs: null, error: msg })
          console.log(`  [${engine.label}] run${i + 1}: FAILED ${msg}`)
        }
      }
      results.set(key, runs)
    }
  }

  // ---- Markdownレポート ----
  const lines: string[] = []
  lines.push('# STTエンジン品質比較ベンチ(ローカル vs クラウド)')
  lines.push('')
  lines.push(`実行日: ${new Date().toISOString()} / 各エンジン×フィクスチャ ${RUNS}回`)
  lines.push('')
  lines.push('- ストリーミング系(whisper.cpp / Apple)の final ms は実時間ペースの音声供給時間(≒音声長)を含む。')
  lines.push('  クラウド系(OpenAI バッチ)の final ms は全音声を持った状態からのHTTP往復時間。絶対値の直接比較は不可。')
  lines.push('- 初回partialはクラウドバッチ方式には存在しないため N/A。')
  lines.push('- Apple SpeechAnalyzer は語尾切れバグ(S27-11、未マージ)が既知。語尾欠けはそのまま記録している。')
  lines.push('- CER は textMetrics.cer(空白・句読点除去の正規化後の文字誤り率)。')
  lines.push('')

  for (const fixture of FIXTURES) {
    lines.push(`## ${fixture.wav} (${fixture.lang}, ${wavDurationSec(fixture.wav).toFixed(1)}s)`)
    lines.push('')
    lines.push(`正解文: **${fixture.reference}**`)
    lines.push('')
    lines.push('| エンジン | run | 認識文 | CER | 初回partial ms | final ms |')
    lines.push('|---|---|---|---|---|---|')
    for (const engine of engines) {
      const runs = results.get(`${fixture.wav}::${engine.label}`) ?? []
      if (engine.skipReason) {
        lines.push(`| ${engine.label} | - | (スキップ: ${engine.skipReason}) | - | - | - |`)
        continue
      }
      runs.forEach((r, i) => {
        const text = r.error ? `(エラー: ${escapeCell(r.error)}) ${escapeCell(r.finalText)}` : escapeCell(r.finalText)
        lines.push(
          `| ${engine.label} | ${i + 1} | ${text} | ${fmtCer(r.cerValue)} | ${fmtMs(r.firstPartialMs)} | ${fmtMs(r.finalMs)} |`
        )
      })
    }
    lines.push('')
  }

  // サマリ(エンジン別平均)
  lines.push('## サマリ(エンジン別平均、エラー行除外)')
  lines.push('')
  lines.push('| エンジン | 平均CER | 平均初回partial ms | 平均final ms | 有効run数 |')
  lines.push('|---|---|---|---|---|')
  for (const engine of engines) {
    const all = FIXTURES.flatMap((f) => results.get(`${f.wav}::${engine.label}`) ?? []).filter((r) => !r.error)
    if (engine.skipReason || all.length === 0) {
      lines.push(`| ${engine.label} | - | - | - | 0(${engine.skipReason ?? '全runエラー'}) |`)
      continue
    }
    const avg = (xs: number[]): string => (xs.length ? (xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(0) : 'N/A')
    const cers = all.map((r) => r.cerValue)
    lines.push(
      `| ${engine.label} | ${fmtCer(cers.reduce((a, b) => a + b, 0) / cers.length)} | ` +
        `${avg(all.map((r) => r.firstPartialMs).filter((v): v is number => v !== null))} | ` +
        `${avg(all.map((r) => r.finalMs).filter((v): v is number => v !== null))} | ${all.length} |`
    )
  }
  lines.push('')
  lines.push('## 所見(定性差)')
  lines.push('')
  lines.push('(実行後に記入: 語尾切れ・幻覚・句読点・固有名詞)')
  lines.push('')

  const report = lines.join('\n')
  console.log('\n' + report)
  mkdirSync(dirname(REPORT_PATH), { recursive: true })
  writeFileSync(REPORT_PATH, report)
  console.log(`\nreport written: ${REPORT_PATH}`)

  stopAllServers()
  process.exit(0)
}

void main()
