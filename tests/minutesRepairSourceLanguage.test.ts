import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { boundedSourceCandidates } from '../src/shared/translationSourceCandidates'
import { AppleTranslator, AppleTranslationError, type AppleMtOptions } from '../src/main/pipeline/translate/appleMt'
import type { TranslateRequest, Translator } from '../src/main/pipeline/translate/Translator'
import { repairMinutesProse } from '../src/main/pipeline/minutes/MinutesLanguageRepair'
import { DetailedMinutesGenerator, MinutesGenerationCache } from '../src/main/pipeline/minutes/DetailedMinutesGenerator'
import { MinutesGenerator } from '../src/main/pipeline/minutes/MinutesGenerator'
import { minutesUnavailableText } from '../src/shared/minutesLanguage'
import type { Lang, MeetingBrief, TranscriptSegment } from '../src/shared/types'
import type { Llm } from '../src/main/pipeline/llm'

const SUPPORTED: Lang[] = ['en', 'ja', 'zh', 'ko', 'es', 'fr', 'de', 'pt', 'hi', 'id', 'vi', 'ar']

describe('S49-6 端末内の原文言語判定を会議の言語へ限定する', () => {
  it('会議の実績言語だけを候補にし、targetを残して重複・auto・未対応を落とす', () => {
    expect(boundedSourceCandidates('ja', ['en', 'en', 'auto', undefined, 'ja'], SUPPORTED)).toEqual(['ja', 'en'])
    // R23/CORE-5: 非既定ペアでも同じ規則(言語をハードコードしない)
    expect(boundedSourceCandidates('zh', ['en'], SUPPORTED)).toEqual(['zh', 'en'])
    expect(boundedSourceCandidates('zh', ['ko', 'vi'], SUPPORTED)).toEqual(['zh', 'ko', 'vi'])
    expect(boundedSourceCandidates('ja', ['en'], ['ja', 'en'])).toEqual(['ja', 'en'])
    // providerが扱わない言語は候補にしない。targetが未対応でも他の候補は残す
    expect(boundedSourceCandidates('ja', ['en', 'ko'], ['ja', 'en'])).toEqual(['ja', 'en'])
    expect(boundedSourceCandidates('hi', ['en'], ['en', 'ja'])).toEqual(['en'])
  })

  it('限定できないときはnullを返し、全対応言語での判定へ戻す', () => {
    expect(boundedSourceCandidates('ja', [], SUPPORTED)).toBeNull()
    expect(boundedSourceCandidates('ja', ['auto', undefined, null], SUPPORTED)).toBeNull()
    // 観測がtargetだけ=別言語の根拠が無い。1言語へ固定せず従来判定に任せる
    expect(boundedSourceCandidates('ja', ['ja', 'ja'], SUPPORTED)).toBeNull()
  })
})

describe('S49-6 AppleTranslatorのauto判定へ候補を渡す', () => {
  const dir = mkdtempSync(join(tmpdir(), 'apple-mt-candidates-'))
  const helper = join(dir, 'fake-translate-apple')
  writeFileSync(helper, `#!/usr/bin/env node
console.log(JSON.stringify({ type: 'ready' }))
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  if (!line.trim()) return
  const req = JSON.parse(line)
  console.log(JSON.stringify({ id: req.id, text: JSON.stringify({ source: req.source, candidates: req.candidates ?? null }) }))
})
`)
  chmodSync(helper, 0o755)
  const opts: AppleMtOptions = {
    helperSrc: helper, helperBin: helper, label: 'apple-mt-candidates',
    languages: { ja: 'ja', en: 'en', zh: 'zh-Hans', fr: 'fr', id: 'id' },
    requestTimeoutMs: 3_000, idleShutdownMs: 90_000
  }
  const translators: AppleTranslator[] = []
  afterAll(() => {
    for (const translator of translators) translator.dispose()
    rmSync(dir, { recursive: true, force: true })
  })
  const collect = async (request: TranslateRequest): Promise<{ source: string; candidates: string[] | null }> => {
    const translator = new AppleTranslator(opts)
    translators.push(translator)
    let out = ''
    for await (const chunk of translator.translateStream(request)) out += chunk
    return JSON.parse(out)
  }

  it('候補があれば会議の言語だけをnativeへ渡し、fr/idのような未導入ペアを選ばせない', async () => {
    expect(await collect({ text: 'Test corpus', targetLang: 'ja', sourceCandidates: ['en', 'auto'], mode: 'subtitle', context: '' }))
      .toEqual({ source: 'auto', candidates: ['ja', 'en'] })
  })

  it('候補が無ければ従来どおり全対応言語、sourceLangがあればauto判定自体を使わない', async () => {
    expect(await collect({ text: 'Test corpus', targetLang: 'ja', mode: 'subtitle', context: '' }))
      .toEqual({ source: 'auto', candidates: ['ja', 'en', 'zh-Hans', 'fr', 'id'] })
    expect(await collect({ text: 'Test corpus', targetLang: 'ja', sourceLang: 'en', sourceCandidates: ['en'], mode: 'subtitle', context: '' }))
      .toEqual({ source: 'en', candidates: null })
  })
})

describe('S49-6 議事録の言語修復は会議の言語だけを候補にする', () => {
  const brief: MeetingBrief = { agenda: '', participants: '', myRole: '', glossary: [] }
  const english = 'The budget is not approved.'
  const chinese = '预算尚未获得批准。'

  /** 端末内判定の模擬: 候補を限定しない要求は別言語へ誤判定し、未導入ペアで落ちる(AP-105)。 */
  function appleLikeTranslator(translate: (text: string) => string) {
    const requests: TranslateRequest[] = []
    const provider: Translator = {
      name: 'apple-mt-like',
      async *translateStream(request) {
        requests.push(request)
        const candidates = boundedSourceCandidates(request.targetLang, request.sourceCandidates ?? [], SUPPORTED)
        if (!candidates) throw new AppleTranslationError('not-installed', 'prepare', 'fr', request.targetLang)
        yield translate(request.text)
      }
    }
    return { requests, provider }
  }

  it('repairMinutesProseが候補をtranslatorへ渡す', async () => {
    const { requests, provider } = appleLikeTranslator(() => chinese)
    const draft = { sections: [{ title: '预算', summary: english, evidenceIds: ['E1'], details: [] }] }
    const result = await repairMinutesProse(draft, 'zh', new Map([['E1', english]]), provider, undefined, { sourceCandidates: ['en'] })
    expect(result.failures).toEqual([])
    expect(requests.map(request => request.sourceCandidates)).toEqual([['en']])
  })

  function segment(id: string, text: string, startMs: number): TranscriptSegment {
    return { id, speaker: 'S1', lang: 'en', text, isFinal: true, startMs }
  }
  const source = [
    segment('s1', 'We should fix the test corpus first.', 0),
    segment('s2', 'The budget is not approved.', 1_000),
    segment('s3', 'We will decide the release date next week.', 2_000)
  ]
  const zh: Record<string, string> = {
    'Test corpus': '测试语料',
    'The team is preparing the test corpus and the budget is still open.': '团队正在准备测试语料，预算尚未确定。',
    'The budget is not approved.': '预算尚未获得批准。',
    'The team prepared the corpus and left the budget open.': '团队准备了语料，预算仍未确定。'
  }
  const fmDocument = JSON.stringify({
    sections: [{
      title: 'Test corpus',
      summary: 'The team is preparing the test corpus and the budget is still open.',
      evidenceIds: ['E1', 'E2', 'E3'],
      details: [{ text: 'The budget is not approved.', speaker: 'S1', evidenceIds: ['E2'] }]
    }],
    decisions: [], actions: [], questions: [], participants: []
  })
  function localLlm(): Llm {
    const create = async (request: { structuredOutput?: string }) => ({
      choices: [{ message: { content: request.structuredOutput === 'minutes-check-v1'
        ? JSON.stringify({ supported: true, explanation: '预算尚未获得批准。' })
        : request.structuredOutput === 'minutes-edit-v1'
          ? JSON.stringify({ overview: 'The team prepared the corpus and left the budget open.', checks: [] })
          : fmDocument } }]
    })
    return { local: true, provider: 'apple', fastModel: 'apple-fm', qualityModel: 'apple-fm',
      client: { chat: { completions: { create } } } } as unknown as Llm
  }

  it('会議言語を候補にすることで、要約済み根拠が未要約へ化けない(AP-105の回帰)', async () => {
    const { requests, provider } = appleLikeTranslator(text => zh[text] ?? text)
    const generator = new DetailedMinutesGenerator(localLlm(), { cache: new MinutesGenerationCache(), minutesTranslator: provider })
    const { document, evidence } = await generator.generateDocument(source, brief, 'zh')

    expect(document.incompleteEvidenceIds).toBeUndefined()
    expect(document.sections.filter(section => section.unavailable)).toEqual([])
    expect(document.sections.flatMap(section => section.evidenceIds).sort())
      .toEqual(evidence.map(entry => entry.evidenceId).sort())
    expect(evidence.every(entry => entry.lang === 'en')).toBe(true)
    expect(requests.every(request => request.sourceCandidates?.join() === 'en')).toBe(true)
  })

  it('保存用議事録に未要約通知と「最終整理は一部未完了」を出さない', async () => {
    const { provider } = appleLikeTranslator(text => zh[text] ?? text)
    const markdown = await new MinutesGenerator(localLlm(), { cache: new MinutesGenerationCache(), minutesTranslator: provider })
      .generate(source, brief, 'zh', 'standard')
    for (const text of minutesUnavailableText('zh')) expect(markdown).not.toContain(text)
    expect(markdown).not.toContain('最终整理尚未全部完成')
    expect(markdown).toContain('测试语料')
  })
})

/**
 * 実地の証拠(CORE-8): 全対応言語を候補にしたNLLanguageRecognizerは短い英語見出しを別言語へ
 * 誤判定する。会議の言語へ限定すると同じ見出しが英語のままになる。
 */
it.runIf(process.platform === 'darwin')('S49-6 実NLLanguageRecognizer: 候補限定で短い見出しの誤判定が消える', () => {
  const swift = readFileSync(join(process.cwd(), 'scripts/translate-apple.swift'), 'utf8')
  const start = swift.indexOf('/// S30-3: source="auto"')
  const end = swift.indexOf('@available(macOS 26.0, *)\nfunc translationErrorCode(', start)
  const scratch = mkdtempSync(join(tmpdir(), 'apple-bounded-candidates-'))
  try {
    const file = join(scratch, 'fixture.swift'), binary = join(scratch, 'fixture')
    writeFileSync(file, `import Foundation\nimport NaturalLanguage\n${swift.slice(start, end)}
let all = ["en", "ja", "zh-Hans", "ko", "es", "fr", "de", "pt-BR", "hi", "id", "vi", "ar"]
let bounded = ["ja", "en"]
let headings = ["Test corpus", "Model install", "Whisper model setup", "Release gate", "Audio routing plan"]
let unbounded = headings.filter { detectLanguage(text: $0, candidates: all) != "en" }
let limited = headings.filter { detectLanguage(text: $0, candidates: bounded) != "en" }
print("\\(unbounded.count > 0),\\(limited.count)")
`)
    execFileSync('xcrun', ['swiftc', file, '-o', binary], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 })
    expect(execFileSync(binary, { encoding: 'utf8', timeout: 10_000 }).trim()).toBe('true,0')
  } finally { rmSync(scratch, { recursive: true, force: true }) }
}, 90_000)
