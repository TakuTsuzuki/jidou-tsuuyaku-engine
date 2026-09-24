// S32-1 実機疎通スモーク: OpenAiRealtimeStt(クラウドSTT主経路)へ短いWAVを流し、
// partial(delta)とfinal(completed)が届くことを確認する。
// 実行: npx tsx scripts/experiments/openai-stt-smoke.ts [wavPath] [language]
//   - wavPath省略時は /usr/bin/say でjaフィクスチャを生成(E2Eと同じ手順)
//   - language省略時は 'ja'('auto' も可=多言語自動判定)
// APIキーの解決順: 環境変数 OPENAI_API_KEY > .env > GUI設定(userData/settings.json)。
// キーの値は出力しない(不変条件: APIキーはmainプロセスのみ・ログへ漏らさない)。
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, unlinkSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import 'dotenv/config' // .env フォールバック(env優先はdotenvの既定挙動)
import { OpenAiRealtimeStt } from '../../experimental/cloud-stt/openaiSpeech'
import { config } from '../../src/main/config'

function resolveApiKey(): string | null {
  if (process.env.OPENAI_API_KEY?.trim()) return process.env.OPENAI_API_KEY.trim()
  // GUI設定(Electron userData。productName=自動通訳くん)
  const settingsPath = join(homedir(), 'Library/Application Support/自動通訳くん/settings.json')
  try {
    if (existsSync(settingsPath)) {
      const raw = JSON.parse(readFileSync(settingsPath, 'utf8')) as { openaiApiKey?: string }
      if (raw.openaiApiKey?.trim()) return raw.openaiApiKey.trim()
    }
  } catch {
    // 壊れた設定ファイルはスキップ(envのみで判定)
  }
  return null
}

function makeJaFixture(): Buffer {
  const aiff = join(tmpdir(), 'openai-stt-smoke.aiff')
  const wav = join(tmpdir(), 'openai-stt-smoke.wav')
  for (const p of [aiff, wav]) if (existsSync(p)) unlinkSync(p)
  execFileSync('/usr/bin/say', ['-v', 'Kyoko', '-o', aiff, '来週の金曜日に予算のレビューを行います'])
  execFileSync('/usr/bin/afconvert', ['--no-filler', '-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', aiff, wav])
  return readFileSync(wav)
}

async function main(): Promise<void> {
  const key = resolveApiKey()
  if (!key) {
    console.error('[smoke] OPENAI_API_KEYを解決できません(env / .env / GUI設定のいずれにも無し)。中止')
    process.exitCode = 1
    return
  }
  process.env.OPENAI_API_KEY = key // 提供元がGUI設定でもプロバイダはenv経由で読む(値は出力しない)

  const wavPath = process.argv[2]
  const language = (process.argv[3] ?? 'ja') as 'ja' | 'en' | 'zh' | 'auto'
  const pcm = (wavPath ? readFileSync(wavPath) : makeJaFixture()).subarray(44)
  console.log(
    `[smoke] model=${config.openaiStt.models[config.openaiStt.modelChoice]} lang=${language} pcm=${pcm.length}B(16kHz mono)`
  )

  const provider = new OpenAiRealtimeStt(config.openaiStt)
  let partials = 0
  let finals = 0
  let done: () => void = () => {}
  const finished = new Promise<void>((r) => (done = r))
  const session = await provider.start({
    language,
    sampleRate: 16000,
    onEvent: (e) => {
      if (e.isFinal) {
        finals++
        console.log(`[smoke] FINAL ${e.utteranceId} lang=${e.lang}: ${e.text}`)
        done()
      } else {
        partials++
        console.log(`[smoke] partial ${e.utteranceId}: ${e.text}`)
      }
    },
    onError: (err) => console.error(`[smoke] onError: ${err.message}`)
  })
  console.log('[smoke] session open')

  // 実会議と同じくキャプチャ相当の連続ストリームで送る(100msチャンク=3200B)。
  // 末尾に2秒の無音を送ってserver_vadに発話境界を確定させる(製品でも室内無音が続く)
  const silence = Buffer.alloc(3200)
  const chunks: Buffer[] = []
  for (let i = 0; i < pcm.length; i += 3200) chunks.push(pcm.subarray(i, i + 3200))
  for (let i = 0; i < 20; i++) chunks.push(silence)
  for (const chunk of chunks) {
    session.sendAudio(chunk)
    await new Promise((r) => setTimeout(r, 40)) // 約2.5倍速の擬似リアルタイム
  }
  // finalを最大15秒待ち、来なければflush(commit)で強制確定を試みる
  const timeout = setTimeout(() => {
    console.log('[smoke] no final yet -> flush(commit)')
    session.flush?.()
  }, 8_000)
  await Promise.race([finished, new Promise((r) => setTimeout(r, 15_000))])
  clearTimeout(timeout)
  await session.close()
  console.log(`[smoke] closed. partials=${partials} finals=${finals}`)
  if (finals === 0) {
    console.error('[smoke] FAIL: finalが届かなかった')
    process.exitCode = 1
  }
}

void main()
