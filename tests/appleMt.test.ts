import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { afterAll, describe, expect, it, vi } from 'vitest'
import {
  AppleTranslator,
  AppleTranslationError,
  prepareApplePair,
  probeApplePairReadiness,
  type AppleMtOptions,
  type AppleMtAttemptTiming
} from '../src/main/pipeline/translate/appleMt'
import { SELECTABLE_LANGUAGE_IDS } from '../src/shared/coreLanguages'

describe('S27-7/S30-3 Apple翻訳の戦略境界', () => {
  const swift = readFileSync(join(process.cwd(), 'scripts/translate-apple.swift'), 'utf8')

  // Native execution is opt-in below. These guards keep all three SDK entry
  // points explicit, including hosts too old to expose preferredStrategy.
  it.each([
    ['makeLanguageAvailability', 'LanguageAvailability'],
    ['makeTranslationConfiguration', 'TranslationSession.Configuration'],
    ['makeInstalledTranslationSession', 'TranslationSession']
  ])('%sは26.4以降lowLatency、旧OSは従来initializerを使う', (factory, initializer) => {
    const body = swift.match(new RegExp(`func ${factory}\\([\\s\\S]*?\\n\\}`))?.[0]
    expect(body, factory).toBeDefined()
    expect(body).toMatch(/if #available\(macOS 26\.4, \*\)/)
    expect(body).toContain('preferredStrategy: .lowLatency')
    expect(body).not.toContain('.highFidelity')
    expect(body).toContain(`return ${initializer}(`)
    expect(body?.match(/preferredStrategy:/g)).toHaveLength(1)
    expect(body?.match(/return /g)).toHaveLength(2)
  })

  it('probeと準備UIを各factoryへ結び、実翻訳と準備照会は同じheadless factoryを共有する', () => {
    expect(swift).toContain('let availability = makeLanguageAvailability()')
    expect(swift).toContain('.translationTask(makeTranslationConfiguration(')
    expect(swift).toMatch(/let headless = makeInstalledTranslationSession\(/)
    expect(swift).toMatch(/let session = makeInstalledTranslationSession\(/)
    // A supported-but-uninstalled low-latency asset must not be reported as
    // installed merely because the high-fidelity assets are already present.
    expect(swift).toContain('session.preferredStrategy == makeLanguageAvailability().preferredStrategy')
  })
})

// Explicit native check: no download/translation calls, only a SwiftUI-owned
// session and installed-asset queries. Run after build-native-translate-apple.
describe.runIf(process.env.JIDO_NATIVE_TRANSLATION_CHECK === '1')('S27-7 Apple翻訳の実準備UI', () => {
  const invoke = async (...args: string[]) => {
    const { stdout } = await promisify(execFile)(join(process.cwd(), 'vendor/bin/translate-apple'), args, { timeout: 15_000 })
    return JSON.parse(stdout.trim())
  }
  it.each([['ja', 'en'], ['ja', 'zh-Hans'], ['en', 'hi']])('%s→%s: UI sessionだけがダウンロード権限を持ち、照会では資産状態を変えない', async (source, target) => {
    const key = `${source}:${target}`
    const before = await invoke('probe', key)
    const checked = await invoke('prepare-check', source, target)
    expect(checked.canRequestDownloads).toBe(true)
    expect(checked.isReady).toBe(before.pairs[key] === 'installed')
    if (checked.strategy !== undefined) {
      expect(checked.strategy).toBe('lowLatency')
      expect(checked.sameStrategyAsHeadless).toBe(true)
      expect(checked.sameStrategyAsAvailability).toBe(true)
    }
    expect(await invoke('probe', key)).toEqual(before)
  }, 30_000)
})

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
  it.each(['not-installed', 'unsupported-source', 'unsupported-target', 'unsupported-pair', 'unidentified-language', 'nothing-to-translate', 'cancelled'])('恒久的なnative失敗 %s は型と解決言語を保って1回で返す', async code => {
    const bin = join(dir, 'typed-' + code)
    writeFileSync(bin, `#!/usr/bin/env node
console.log(JSON.stringify({type:'ready'}));
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 const r=JSON.parse(line);console.log(JSON.stringify({id:r.id,error:{code:${JSON.stringify(code)},phase:'prepare',resolvedSource:'fr',target:'ja'}}));
});
`)
    chmodSync(bin, 0o755)
    const timings: AppleMtAttemptTiming[] = []
    const translator = new AppleTranslator({ ...opts, helperSrc: bin, helperBin: bin, languages: { ...opts.languages, fr: 'fr' }, onAttemptTiming: t => timings.push(t) })
    translators.push(translator)
    const error = await collect(translator, { text: 'public fixture', targetLang: 'ja', mode: 'subtitle', context: '' }).catch(error => error)
    expect(error).toBeInstanceOf(AppleTranslationError)
    expect(error).toMatchObject({ code, phase: 'prepare', resolvedSource: 'fr', target: 'ja' })
    expect(timings).toHaveLength(1)
    expect(error.message).not.toContain('public fixture')
  })

  it('生成文contextだけをauto推定へ渡し、一時native失敗は同じcontextで1回再試行する', async () => {
    const bin = join(dir, 'context-retry')
    writeFileSync(bin, `#!/usr/bin/env node
let count=0;console.log(JSON.stringify({type:'ready'}));
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 const r=JSON.parse(line);if(++count===1)console.log(JSON.stringify({id:r.id,error:{code:'internal',phase:'translate',resolvedSource:'en',target:'ja'}}));
 else console.log(JSON.stringify({id:r.id,text:JSON.stringify({source:r.source,languageContext:r.languageContext,text:r.text})}));
});
`)
    chmodSync(bin, 0o755)
    const timings: AppleMtAttemptTiming[] = []
    const translator = new AppleTranslator({ ...opts, helperSrc: bin, helperBin: bin, onAttemptTiming: t => timings.push(t) })
    translators.push(translator)
    const languageContext = 'The team discussed the agenda items for the next project meeting.'
    const result = await collect(translator, { text: 'agenda items', languageContext, targetLang: 'ja', mode: 'subtitle', context: 'must not reach native' })
    expect(JSON.parse(result)).toEqual({ source: 'auto', languageContext, text: 'agenda items' })
    expect(timings.map(t => t.attempt)).toEqual([1, 2])
  })

  it('Apple pair readinessをinstalled/supported/unsupported/unknownのまま保持し、forceで再確認する', async () => {
    const probeHelper = join(dir, 'fake-probe-translate-apple')
    writeFileSync(
      probeHelper,
      `#!/usr/bin/env node
const args = process.argv.slice(2)
if (args[0] === 'probe') {
  const pairs = Object.fromEntries(args.slice(1).map((pair) => [pair,
    pair === 'en:ja' ? 'installed' : pair === 'en:hi' ? 'supported' : 'unsupported']))
  console.log(JSON.stringify({ available: true, pairs }))
} else if (args[0] === 'prepare') {
  console.log(JSON.stringify({ status: 'installed' }))
}
`
    )
    chmodSync(probeHelper, 0o755)
    const probeOpts = {
      ...opts,
      helperSrc: probeHelper,
      helperBin: probeHelper,
      languages: { en: 'en', ja: 'ja', hi: 'hi', ar: 'ar' }
    }
    await expect(probeApplePairReadiness(probeOpts, 'en', 'ja')).resolves.toBe('installed')
    await expect(probeApplePairReadiness(probeOpts, 'en', 'hi')).resolves.toBe('supported')
    await expect(probeApplePairReadiness(probeOpts, 'en', 'ar')).resolves.toBe('unsupported')
    await expect(probeApplePairReadiness(probeOpts, 'xx', 'ja')).resolves.toBe('unknown')
    await expect(probeApplePairReadiness(probeOpts, 'en', 'hi', { force: true })).resolves.toBe('supported')
    expect(SELECTABLE_LANGUAGE_IDS).toEqual([
      'en', 'ja', 'zh-Hans', 'ko', 'es', 'fr', 'de', 'pt-BR'
    ])
    const coreSource = readFileSync(join(process.cwd(), 'src/shared/coreLanguages.ts'), 'utf8')
    const preferencesSource = readFileSync(
      join(process.cwd(), 'src/main/language/LanguagePreferencesService.ts'),
      'utf8'
    )
    expect(coreSource).not.toContain('appleMt')
    expect(preferencesSource).not.toContain('probeApplePair')
  })

  it('feature開始直前のforce再probeがstale installed cacheを上書きする', async () => {
    const state = join(dir, 'probe-state.txt')
    const probeHelper = join(dir, 'fake-changing-probe-translate-apple')
    writeFileSync(state, 'installed')
    writeFileSync(
      probeHelper,
      `#!/usr/bin/env node
const fs = require('node:fs')
const status = fs.readFileSync(${JSON.stringify(state)}, 'utf8').trim()
const pair = process.argv[3]
console.log(JSON.stringify({ available: true, pairs: { [pair]: status } }))
`
    )
    chmodSync(probeHelper, 0o755)
    const probeOpts = {
      ...opts,
      helperSrc: probeHelper,
      helperBin: probeHelper,
      languages: { en: 'en', hi: 'hi' }
    }
    await expect(probeApplePairReadiness(probeOpts, 'en', 'hi')).resolves.toBe('installed')
    writeFileSync(state, 'unsupported')
    await expect(probeApplePairReadiness(probeOpts, 'en', 'hi')).resolves.toBe('installed')
    await expect(
      probeApplePairReadiness(probeOpts, 'en', 'hi', { force: true })
    ).resolves.toBe('unsupported')
  })

  it('supported pairのprepare後にinstalledを返し、失敗はunknownへ閉じる', async () => {
    const probeHelper = join(dir, 'fake-prepare-translate-apple')
    writeFileSync(
      probeHelper,
      `#!/usr/bin/env node
if (process.argv[2] === 'prepare') console.log(JSON.stringify({ status: 'installed' }))
else process.exit(2)
`
    )
    chmodSync(probeHelper, 0o755)
    const prepareOpts = {
      ...opts,
      helperSrc: probeHelper,
      helperBin: probeHelper,
      languages: { en: 'en', hi: 'hi' }
    }
    await expect(prepareApplePair(prepareOpts, 'en', 'hi')).resolves.toBe('installed')
    await expect(prepareApplePair(prepareOpts, 'xx', 'hi')).resolves.toBe('unknown')

    const failingHelper = join(dir, 'fake-failing-prepare-translate-apple')
    writeFileSync(failingHelper, '#!/usr/bin/env node\nprocess.exit(2)\n')
    chmodSync(failingHelper, 0o755)
    await expect(
      prepareApplePair(
        { ...prepareOpts, helperSrc: failingHelper, helperBin: failingHelper },
        'en',
        'hi'
      )
    ).resolves.toBe('unknown')
  })
  it('Apple probeが応答しない場合は有限timeoutでunknownへ閉じる', async () => {
    const hangingHelper = join(dir, 'fake-hanging-probe-translate-apple')
    writeFileSync(hangingHelper, '#!/usr/bin/env node\nsetInterval(() => {}, 1_000)\n')
    chmodSync(hangingHelper, 0o755)
    const startedAt = Date.now()

    await expect(probeApplePairReadiness({
      ...opts,
      helperSrc: hangingHelper,
      helperBin: hangingHelper,
      languages: { en: 'en', ja: 'ja' },
      requestTimeoutMs: 50
    }, 'en', 'ja', { force: true })).resolves.toBe('unknown')

    expect(Date.now() - startedAt).toBeLessThan(2_000)
  })

  it('試行診断は待ち・起動・処理を区別し、本文や例外文を含めない', async () => {
    const timings: AppleMtAttemptTiming[] = []
    const translator = new AppleTranslator({ ...opts, onAttemptTiming: timing => timings.push(timing) })
    translators.push(translator)
    const text = 'FAIL_ONCE synthetic confidential phrase'
    await collect(translator, { text, sourceLang: 'zh', targetLang: 'ja', mode: 'subtitle', context: '' })
    expect(timings.map(timing => [timing.attempt, timing.outcome])).toEqual([[1, 'provider-error'], [2, 'completed']])
    for (const timing of timings) {
      expect(Object.keys(timing).sort()).toEqual(['attempt', 'outcome', 'processingMs', 'queueMs', 'startupMs', 'totalMs'])
      expect(timing.queueMs).toBeGreaterThanOrEqual(0)
      expect(timing.startupMs).toBeGreaterThanOrEqual(0)
      expect(timing.processingMs).toBeGreaterThanOrEqual(0)
      expect(timing.queueMs + timing.startupMs + timing.processingMs).toBeCloseTo(timing.totalMs)
    }
    expect(JSON.stringify(timings)).not.toContain(text)
    expect(JSON.stringify(timings)).not.toContain('transient failure')
  })

  it('診断callbackの例外は成功した翻訳の再試行を起こさない', async () => {
    const callback = vi.fn(() => { throw new Error('observer failed') })
    const translator = new AppleTranslator({ ...opts, onAttemptTiming: callback })
    translators.push(translator)
    await expect(collect(translator, { text: 'hello', sourceLang: 'en', targetLang: 'ja', mode: 'subtitle', context: '' })).resolves.toBe('en||ja|hello')
    expect(callback).toHaveBeenCalledOnce()
  })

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

  it('回帰runnerが所有プロセスだけを監視できる', async () => {
    const translator = makeTranslator()
    expect(translator.processId()).toBeNull()
    await collect(translator, {
      text: 'process probe',
      targetLang: 'ja',
      sourceLang: 'en',
      mode: 'subtitle',
      context: ''
    })
    const pid = translator.processId()
    const child = translator.ownedProcess()
    expect(pid).toBeTypeOf('number')
    expect(pid).toBeGreaterThan(0)
    expect(child?.pid).toBe(pid)
    translator.dispose()
    expect(translator.processId()).toBeNull()
    expect(translator.ownedProcess()).toBeNull()
  })
})

/**
 * S43-6: 翻訳キューの直列化とタイムアウト起算。
 * 実ヘルパー(translate-apple serve)はstdinを1件ずつ処理する完全直列ループ。
 * 旧実装はキュー待ち中の要求にもrequestTimeoutMsのタイマーを起動していたため、
 * 先頭の長文1件で後続が全滅し、失敗時の同文再投入が渋滞をさらに太らせた。
 */
/**
 * S52-13: リクエストタイムアウト時はpendingのrejectだけでなく**子プロセスも破棄**する。
 * 再起動契機がexitのみだと、応答停止したまま生きているヘルパー(Translation frameworkの
 * 言語資産DL待ち等)が1-in-flight直列チェーンを永久に塞ぎ、以降の字幕訳が全滅する。
 */
describe('S52-13 ハングしたヘルパーの破棄と再spawn', () => {
  it('requestタイムアウトで子プロセスをkillし、次要求は既存の再spawn機構で成功する', async () => {
    const spawnLog = join(dir, 'hang-spawn-log.txt')
    const hangHelper = join(dir, 'fake-hang-translate-apple')
    // 起動ごとにpidを記録し、text=HANGへは永久に応答しない(プロセスは生き続ける)
    writeFileSync(
      hangHelper,
      `#!/usr/bin/env node
const fs = require('node:fs')
fs.appendFileSync(${JSON.stringify(spawnLog)}, process.pid + '\\n')
const readline = require('node:readline')
const rl = readline.createInterface({ input: process.stdin })
console.log(JSON.stringify({ type: 'ready' }))
rl.on('line', (line) => {
  if (!line.trim()) return
  const req = JSON.parse(line)
  if (req.text.includes('HANG')) return
  console.log(JSON.stringify({ id: req.id, text: 'ok:' + req.text }))
})
`
    )
    chmodSync(hangHelper, 0o755)
    const translator = new AppleTranslator({
      ...opts,
      helperSrc: hangHelper,
      helperBin: hangHelper,
      label: 'apple-mt-hang',
      requestTimeoutMs: 200
    })
    translators.push(translator)
    await expect(
      collect(translator, { text: 'HANG waiting for language assets', targetLang: 'ja', sourceLang: 'en', mode: 'subtitle', context: '' })
    ).rejects.toThrow('apple-mt request timeout')
    // タイムアウト時点でプロセスは破棄済み(pendingを消すだけでは足りない)
    expect(translator.isRunning()).toBe(false)
    // 後続要求は既存のensureChild再spawnで新プロセスが立ち、成功する
    expect(await collect(translator, { text: 'after', targetLang: 'ja', sourceLang: 'en', mode: 'subtitle', context: '' })).toBe(
      'ok:after'
    )
    expect(translator.isRunning()).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 100))
    // 初回(+S30-3の同一要求1回再試行)で2 spawn、回復で1 spawn=killループにならない
    const pids = readFileSync(spawnLog, 'utf8').trim().split('\n').map(Number)
    expect(pids).toHaveLength(3)
    // ハングしていた旧プロセスは実際にkillされている
    expect(() => process.kill(pids[0], 0)).toThrow()
    expect(() => process.kill(pids[1], 0)).toThrow()
  })
})

describe('S43-6 翻訳キューの直列化(1-in-flight)とタイムアウト起算', () => {
  it('ヘルパーには同時に1件しか流さない(overlapで落ちない)', async () => {
    // 未応答中に次の行が来たらerrorを返す=直列制約を機械検証するフェイク
    const strictHelper = join(dir, 'fake-serial-strict')
    writeFileSync(
      strictHelper,
      `#!/usr/bin/env node
const readline = require('node:readline')
const rl = readline.createInterface({ input: process.stdin })
console.log(JSON.stringify({ type: 'ready' }))
let outstanding = 0
rl.on('line', (line) => {
  if (!line.trim()) return
  const req = JSON.parse(line)
  if (outstanding > 0) {
    console.log(JSON.stringify({ id: req.id, error: 'overlap' }))
    return
  }
  outstanding++
  setTimeout(() => {
    outstanding--
    console.log(JSON.stringify({ id: req.id, text: 'ok:' + req.text }))
  }, 300)
})
`
    )
    chmodSync(strictHelper, 0o755)
    const translator = new AppleTranslator({
      ...opts,
      helperSrc: strictHelper,
      helperBin: strictHelper,
      label: 'apple-mt-serial'
    })
    translators.push(translator)
    const results = await Promise.all([
      collect(translator, { text: 'one', targetLang: 'ja', sourceLang: 'en', mode: 'subtitle', context: '' }),
      collect(translator, { text: 'two', targetLang: 'ja', sourceLang: 'en', mode: 'subtitle', context: '' }),
      collect(translator, { text: 'three', targetLang: 'ja', sourceLang: 'en', mode: 'subtitle', context: '' })
    ])
    expect(results).toEqual(['ok:one', 'ok:two', 'ok:three'])
  })

  it('requestTimeoutMsはキュー待ちを数えない(処理開始からの計測)', async () => {
    // 1件300msの直列ヘルパー。timeout=500msでも3件連続が全部成功する
    // (旧実装は投入時起算のため2件目以降がtimeout→再投入→連鎖失敗した)
    const slowHelper = join(dir, 'fake-serial-slow')
    writeFileSync(
      slowHelper,
      `#!/usr/bin/env node
const readline = require('node:readline')
const rl = readline.createInterface({ input: process.stdin })
console.log(JSON.stringify({ type: 'ready' }))
const queue = []
let busy = false
function next() {
  if (busy || queue.length === 0) return
  busy = true
  const req = queue.shift()
  setTimeout(() => {
    console.log(JSON.stringify({ id: req.id, text: 'slow:' + req.text }))
    busy = false
    next()
  }, 300)
}
rl.on('line', (line) => {
  if (!line.trim()) return
  queue.push(JSON.parse(line))
  next()
})
`
    )
    chmodSync(slowHelper, 0o755)
    const translator = new AppleTranslator({
      ...opts,
      helperSrc: slowHelper,
      helperBin: slowHelper,
      label: 'apple-mt-slow',
      requestTimeoutMs: 500
    })
    translators.push(translator)
    const results = await Promise.all([
      collect(translator, { text: 'a', targetLang: 'ja', sourceLang: 'en', mode: 'subtitle', context: '' }),
      collect(translator, { text: 'b', targetLang: 'ja', sourceLang: 'en', mode: 'subtitle', context: '' }),
      collect(translator, { text: 'c', targetLang: 'ja', sourceLang: 'en', mode: 'subtitle', context: '' })
    ])
    expect(results).toEqual(['slow:a', 'slow:b', 'slow:c'])
  })
})


describe('S43-6/S52-13 翻訳要求とhelperの所有境界', () => {
  function controlled(name: string) {
    const trace = join(dir, name + '.jsonl')
    const executable = join(dir, name)
    writeFileSync(executable, `#!/usr/bin/env node
const fs = require('node:fs')
const record = (event) => fs.appendFileSync(${JSON.stringify(trace)}, JSON.stringify(event) + '\\n')
record({ kind: 'spawn', pid: process.pid })
process.on('SIGTERM', () => setTimeout(() => process.exit(0), 150))
console.log(JSON.stringify({ type: 'ready' }))
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const req = JSON.parse(line)
  record({ kind: 'request', text: req.text })
  if (req.text === 'HANG') return
  setTimeout(() => console.log(JSON.stringify({ id: req.id, text: 'ok:' + req.text })), 350)
})
`)
    chmodSync(executable, 0o755)
    const translator = new AppleTranslator({ ...opts, helperSrc: executable, helperBin: executable, requestTimeoutMs: 2_000 })
    translators.push(translator)
    const events = () => existsSync(trace) ? readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : []
    const started = (text: string) => vi.waitFor(() => expect(events().some(event => event.text === text)).toBe(true), { timeout: 3_000 })
    const request = (text: string, signal?: AbortSignal) => collect(translator, { text, signal, sourceLang: 'zh', targetLang: 'ja', mode: 'speak', context: '' })
    return { translator, events, started, request }
  }

  it('開始前に中止した要求はhelperを起動しない', async () => {
    const { request, events } = controlled('already-aborted')
    await expect(request('never', AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
    expect(events()).toEqual([])
  })

  it('キュー内の中止は先行要求を止めず、取消要求をdispatchしない', async () => {
    const { request, started, events } = controlled('queue-cancel')
    const first = request('first')
    void first.catch(() => {})
    await started('first')
    const controller = new AbortController()
    const queued = request('cancelled', controller.signal)
    const rejected = expect(queued).rejects.toMatchObject({ name: 'AbortError' })
    controller.abort()
    await rejected
    await expect(first).resolves.toBe('ok:first')
    await expect(request('last')).resolves.toBe('ok:last')
    expect(events().filter(event => event.kind === 'request').map(event => event.text)).toEqual(['first', 'last'])
  })

  it('実行中の中止は即終了し、古いhelperの遅延exitが次の要求を壊さない', async () => {
    const { request, started, events } = controlled('active-cancel')
    const controller = new AbortController()
    const active = request('HANG', controller.signal)
    const rejection = active.catch(error => error)
    await started('HANG')
    controller.abort()
    expect(await rejection).toMatchObject({ name: 'AbortError' })
    await expect(request('next')).resolves.toBe('ok:next')
    expect(events().filter(event => event.kind === 'request').map(event => event.text)).toEqual(['HANG', 'next'])
  })

  it('disposeは旧キューを破棄し、明示的な新要求だけが再起動できる', async () => {
    const { translator, request, started, events } = controlled('dispose-queue')
    const first = request('first')
    void first.catch(() => {})
    await started('first')
    const queued = request('cancelled')
    const old = Promise.allSettled([first, queued])
    translator.dispose()
    const next = request('next')
    expect((await old).map(result => result.status)).toEqual(['rejected', 'rejected'])
    await expect(next).resolves.toBe('ok:next')
    expect(events().filter(event => event.kind === 'request').map(event => event.text)).toEqual(['first', 'next'])
  })
})
