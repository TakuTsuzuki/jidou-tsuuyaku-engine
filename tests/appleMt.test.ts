import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { AppleTranslator, type AppleMtOptions } from '../src/main/pipeline/translate/appleMt'

/**
 * S30-3: localモード字幕翻訳=Apple Translation一本(LLM縮退なし)。
 * translate-appleのserveプロトコルを模すフェイクヘルパーで、auto言語判定要求・
 * 失敗時のApple再試行・R23非既定ペアの言語表参照を検証する。
 */

const dir = mkdtempSync(join(tmpdir(), 'apple-mt-test-'))
const helper = join(dir, 'fake-translate-apple')
// フェイク: text に FAIL_ONCE を含む最初の要求だけ error を返し、以降は
// "<source>|<candidates>|<target>|<text>" を訳文として返す
writeFileSync(
  helper,
  `#!/usr/bin/env node
const readline = require('node:readline')
const rl = readline.createInterface({ input: process.stdin })
console.log(JSON.stringify({ type: 'ready' }))
const failed = new Set()
rl.on('line', (line) => {
  if (!line.trim()) return
  const req = JSON.parse(line)
  if (req.text.includes('FAIL_ONCE') && !failed.has(req.text)) {
    failed.add(req.text)
    console.log(JSON.stringify({ id: req.id, error: 'transient failure' }))
    return
  }
  const echo = [req.source, (req.candidates ?? []).join(','), req.target, req.text].join('|')
  console.log(JSON.stringify({ id: req.id, text: echo }))
})
`
)
chmodSync(helper, 0o755)

// helperSrc=helperBin(同一mtime)にするとensureHelperのswiftcビルドがスキップされる
const opts: AppleMtOptions = {
  helperSrc: helper,
  helperBin: helper,
  label: 'apple-mt-test',
  languages: { ja: 'ja', en: 'en', zh: 'zh-Hans' },
  requestTimeoutMs: 3_000,
  idleShutdownMs: 90_000
}

const translators: AppleTranslator[] = []
function makeTranslator(): AppleTranslator {
  const translator = new AppleTranslator(opts)
  translators.push(translator)
  return translator
}

async function collect(translator: AppleTranslator, req: Parameters<AppleTranslator['translateStream']>[0]): Promise<string> {
  let out = ''
  for await (const chunk of translator.translateStream(req)) out += chunk
  return out
}

afterAll(() => {
  for (const t of translators) t.dispose()
  rmSync(dir, { recursive: true, force: true })
})

describe('S30-3 AppleTranslator(Apple一本+再試行)', () => {
  it('sourceLang既知は言語表で変換して1チャンクyieldする', async () => {
    const text = await collect(makeTranslator(), {
      text: 'hello',
      targetLang: 'ja',
      sourceLang: 'en',
      mode: 'subtitle',
      context: ''
    })
    expect(text).toBe('en||ja|hello')
  })

  it('sourceLang不明はsource=auto+candidates(サポート言語)で依頼する', async () => {
    const text = await collect(makeTranslator(), {
      text: 'unknown language text',
      targetLang: 'ja',
      mode: 'subtitle',
      context: ''
    })
    expect(text).toBe('auto|ja,en,zh-Hans|ja|unknown language text')
  })

  it('失敗は同一要求をAppleで1回だけ再試行する(LLM縮退なし)', async () => {
    const text = await collect(makeTranslator(), {
      text: 'FAIL_ONCE budget review',
      targetLang: 'en',
      sourceLang: 'ja',
      mode: 'subtitle',
      context: ''
    })
    expect(text).toBe('ja||en|FAIL_ONCE budget review')
  })

  it('R23: 非既定ペア(zh→ja)も言語表参照のみで成立する(zh→zh-Hans変換)', async () => {
    const text = await collect(makeTranslator(), {
      text: '预算',
      targetLang: 'ja',
      sourceLang: 'zh',
      mode: 'subtitle',
      context: ''
    })
    expect(text).toBe('zh-Hans||ja|预算')
  })
})


/**
 * S30-9/S30-17(T72/T73): 翻訳レーンにも**機構的な裏づけ**を与える。
 * FM側(appleFm.test.ts)だけがレーン別プロセスとアイドル停止をテストで守っており、
 * 翻訳側は同じ作法を実装しながらテストが無かった(CORE-0「片側だけ直した」状態)。
 */
describe('S30-9/S30-17 翻訳レーンの分離とアイドル停止', () => {
  it('レーンが違えば別インスタンス=別プロセスになる(字幕と逐次通訳が互いを待たせない)', () => {
    const listen = new AppleTranslator({ ...opts, lane: 'listen' })
    const speak = new AppleTranslator({ ...opts, lane: 'speak' })
    translators.push(listen, speak)
    expect(listen).not.toBe(speak)
    expect(listen.name).toContain('[listen]')
    expect(speak.name).toContain('[speak]')
    // 生成時点ではまだプロセスを起こさない(使わないレーンは無コスト)
    expect(listen.isRunning()).toBe(false)
    expect(speak.isRunning()).toBe(false)
  })

  it('無操作が続いたら常駐プロセスを畳み、次の要求で再起動する', async () => {
    const translator = new AppleTranslator({ ...opts, lane: 'idle-test', idleShutdownMs: 120 })
    translators.push(translator)
    const req = {
      text: 'hello',
      targetLang: 'ja' as const,
      sourceLang: 'en' as const,
      mode: 'subtitle' as const,
      context: ''
    }
    await collect(translator, req)
    expect(translator.isRunning()).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(translator.isRunning()).toBe(false)
    // 畳んでも使える
    expect(await collect(translator, req)).toBe('en||ja|hello')
    expect(translator.isRunning()).toBe(true)
  })
})
