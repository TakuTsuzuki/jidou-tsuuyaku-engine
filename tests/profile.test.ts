import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { distillProfile } from '../src/main/pipeline/profile/distill'
import { profilePromptSection } from '../src/main/pipeline/profile/inject'
import { loadProfile, saveProfile } from '../src/main/pipeline/profile/store'
import { capProfile, estimateTokens } from '../src/main/pipeline/profile/tokens'
import type { SpeakerProfile } from '../src/main/pipeline/profile/types'
import { EMPTY_PROFILE } from '../src/main/pipeline/profile/types'
import type { Llm } from '../src/main/pipeline/llm'

const profile = (overrides: Partial<SpeakerProfile> = {}): SpeakerProfile => ({
  glossary: [],
  stylePairs: [],
  topics: [],
  updatedAt: 123,
  ...overrides
})

describe('R14 estimateTokens', () => {
  it('入力を末尾に追加しても推定値が減らない', () => {
    const samples = ['', 'a', 'ab', 'abc', 'abcd', 'abcde', 'abcde日', 'abcde日本']
    const estimates = samples.map(estimateTokens)

    for (let i = 1; i < estimates.length; i += 1) {
      expect(estimates[i]).toBeGreaterThanOrEqual(estimates[i - 1])
    }
  })

  it('ASCIIは約4文字、非ASCIIは約1.5文字を1トークンとして切り上げる', () => {
    expect(estimateTokens('')).toBe(0)
    expect(estimateTokens('abcd')).toBe(1)
    expect(estimateTokens('abcde')).toBe(2)
    expect(estimateTokens('日')).toBe(1)
    expect(estimateTokens('日本語')).toBe(2)
  })
})

describe('R13/R14 capProfile', () => {
  it('term重複は後勝ちで除去する', () => {
    const capped = capProfile(
      profile({
        glossary: [
          { term: 'Agent', translation: '旧訳' },
          { term: 'Codex', translation: 'コーデックス' },
          { term: 'Agent', translation: 'エージェント' }
        ]
      }),
      10_000
    )

    expect(capped.glossary).toEqual([
      { term: 'Codex', translation: 'コーデックス' },
      { term: 'Agent', translation: 'エージェント' }
    ])
  })

  it('古いtopics、古いstylePairs、古いglossary(先頭)の順に削る', () => {
    const original = profile({
      // distill.tsのマージ順: glossaryは末尾が最新、stylePairs/topicsは先頭が最新
      glossary: [
        { term: 'drop-oldest', translation: '先頭' },
        { term: 'keep', translation: '保持' }
      ],
      stylePairs: [
        { source: '新しい言い方', target: 'new style' },
        { source: '古い言い方', target: 'old style' }
      ],
      topics: ['新しいトピック', '古いトピック']
    })

    const withoutOldTopic = profile({ ...original, topics: ['新しいトピック'] })
    const topicBudget = estimateTokens(profilePromptSection(withoutOldTopic, 10_000))
    expect(capProfile(original, topicBudget)).toEqual(withoutOldTopic)

    const withoutTopicsAndOldStyle = profile({
      ...original,
      stylePairs: [{ source: '新しい言い方', target: 'new style' }],
      topics: []
    })
    const styleBudget = estimateTokens(profilePromptSection(withoutTopicsAndOldStyle, 10_000))
    expect(capProfile(original, styleBudget)).toEqual(withoutTopicsAndOldStyle)

    const withoutTopicsStylesAndOldestGlossary = profile({
      ...original,
      glossary: [{ term: 'keep', translation: '保持' }],
      stylePairs: [],
      topics: []
    })
    const glossaryBudget = estimateTokens(
      profilePromptSection(withoutTopicsStylesAndOldestGlossary, 10_000)
    )
    expect(capProfile(original, glossaryBudget)).toEqual(withoutTopicsStylesAndOldestGlossary)
  })

  it('上限超過時も今回蒸留で追加した用語(末尾)は生き残り、後勝ち重複除去は保たれる', () => {
    // distill.tsと同じマージ順(prev.glossary → distilled.glossary)を再現する
    const prevGlossary = Array.from({ length: 20 }, (_, i) => ({
      term: `旧用語-${i}`,
      translation: `old-term-${i}`
    }))
    const distilled = [
      { term: '旧用語-3', translation: 'renamed-3' },
      { term: '新用語', translation: 'new-term' }
    ]
    const original = profile({ glossary: [...prevGlossary, ...distilled], stylePairs: [], topics: [] })
    const budget = estimateTokens(profilePromptSection(original, 10_000)) - 1

    const capped = capProfile(original, budget)
    expect(capped.glossary.length).toBeLessThan(original.glossary.length)
    expect(capped.glossary.at(-1)).toEqual({ term: '新用語', translation: 'new-term' })
    expect(capped.glossary.find((entry) => entry.term === '旧用語-3')).toEqual({
      term: '旧用語-3',
      translation: 'renamed-3'
    })
    expect(capped.glossary.some((entry) => entry.term === '旧用語-0')).toBe(false)
  })

  it('返却プロファイルの推定トークン数を必ず上限内にする', () => {
    const original = profile({
      glossary: Array.from({ length: 8 }, (_, i) => ({
        term: `term-${i}`,
        translation: `長い対訳-${i}`
      })),
      stylePairs: Array.from({ length: 8 }, (_, i) => ({ source: `日本語のスタイル例-${i}`, target: `English style example ${i}` })),
      topics: Array.from({ length: 8 }, (_, i) => `会議トピックの要約-${i}`)
    })

    for (const maxTokens of [0, 1, 5, 10, 25, 50, 100]) {
      const capped = capProfile(original, maxTokens)
      const rendered = profilePromptSection(capped, 10_000)
      expect(estimateTokens(rendered)).toBeLessThanOrEqual(maxTokens)
    }
  })
})

describe('R14/V7 profilePromptSection', () => {
  it('どの上限でも注入断片を絶対に超過させない', () => {
    const original = profile({
      glossary: [{ term: 'コンテキストウィンドウ', translation: 'context window' }],
      stylePairs: [{ source: '確認して折り返します', target: 'I will check and get back to you.' }],
      topics: ['低遅延なリアルタイム通訳の設計']
    })

    for (let maxTokens = 0; maxTokens <= 80; maxTokens += 1) {
      const section = profilePromptSection(original, maxTokens)
      expect(estimateTokens(section)).toBeLessThanOrEqual(maxTokens)
    }
  })

  it('空プロファイルは空文字を返す', () => {
    expect(profilePromptSection(EMPTY_PROFILE, 2000)).toBe('')
  })
})

describe('R13 profile store', () => {
  it('profile.jsonへ保存して読み戻せる', () => {
    const dir = mkdtempSync(join(tmpdir(), 'profile-store-'))
    const expected = profile({
      glossary: [{ term: '蒸留', translation: 'distillation' }],
      stylePairs: [{ source: 'お願いします', target: 'Thank you in advance.' }],
      topics: ['プロファイルストアの設計']
    })

    try {
      saveProfile(join(dir, 'nested'), expected)
      expect(loadProfile(join(dir, 'nested'))).toEqual(expected)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('ファイルなし・壊れたJSON・不正な構造でもthrowせず空プロファイルを返す', () => {
    const dir = mkdtempSync(join(tmpdir(), 'profile-store-corrupt-'))

    try {
      expect(loadProfile(dir)).toEqual(EMPTY_PROFILE)

      writeFileSync(join(dir, 'profile.json'), '{broken json', 'utf8')
      expect(loadProfile(dir)).toEqual(EMPTY_PROFILE)

      writeFileSync(join(dir, 'profile.json'), JSON.stringify({ glossary: 'invalid' }), 'utf8')
      expect(loadProfile(dir)).toEqual(EMPTY_PROFILE)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('R13/R14 distillProfile', () => {
  const fakeLlm = (create: ReturnType<typeof vi.fn>, local = false): Llm =>
    ({
      client: { chat: { completions: { create } } },
      fastModel: 'fast-test',
      qualityModel: 'quality-test',
      label: 'test',
      local
    }) as unknown as Llm

  it('qualityModelで抽出し、現在会議を新しい順にマージする', async () => {
    const create = vi.fn().mockResolvedValue({
      choices: [
        {
          message: {
            content:
              '<think>ignored</think>```json\n{"glossary":[{"term":"Agent","translation":"エージェント"}],"stylePairs":[{"ja":"確認します","en":"I will check."}],"topic":"エージェント設計"}\n```'
          }
        }
      ]
    })
    const prev = profile({
      glossary: [
        { term: 'Agent', translation: '旧訳' },
        { term: 'Context', translation: '文脈' }
      ],
      stylePairs: [{ source: '以前の表現', target: 'Previous phrasing.' }],
      topics: ['以前の会議']
    })

    const result = await distillProfile(fakeLlm(create), '# Minutes\nme: 確認します', prev)

    expect(result).toEqual({
      glossary: [
        { term: 'Context', translation: '文脈' },
        { term: 'Agent', translation: 'エージェント' }
      ],
      stylePairs: [
        { source: '確認します', target: 'I will check.' },
        { source: '以前の表現', target: 'Previous phrasing.' }
      ],
      topics: ['エージェント設計', '以前の会議'],
      updatedAt: expect.any(Number)
    })
    expect(create).toHaveBeenCalledOnce()
    const request = create.mock.calls[0][0] as {
      model: string
      response_format?: unknown
      messages: Array<{ content: string }>
    }
    expect(request.model).toBe('quality-test')
    expect(request.response_format).toEqual({ type: 'json_object' })
    expect(request.messages[1].content).toContain('# Minutes')
  })

  it('ローカルLLM(Apple FM)ではresponse_formatを送らない', async () => {
    const create = vi.fn().mockResolvedValue({
      choices: [
        {
          message: { content: '{"glossary":[],"stylePairs":[],"topic":"ローカル会議"}' }
        }
      ]
    })

    await distillProfile(fakeLlm(create, true), 'minutes', EMPTY_PROFILE)

    const request = create.mock.calls[0][0] as {
      response_format?: unknown
      messages: Array<{ content: string }>
    }
    expect(request.response_format).toBeUndefined()
  })

  it('APIエラーまたは不正な応答ならprevをそのまま返す', async () => {
    const prev = profile({ topics: ['保持するトピック'] })
    const rejected = vi.fn().mockRejectedValue(new Error('offline'))
    const malformed = vi.fn().mockResolvedValue({ choices: [{ message: { content: '{}' } }] })

    await expect(distillProfile(fakeLlm(rejected), 'minutes', prev)).resolves.toBe(prev)
    await expect(distillProfile(fakeLlm(malformed), 'minutes', prev)).resolves.toBe(prev)
  })
})

describe('S2-11: 用語集のターゲット言語フィルタ(R23)', () => {
  const polluted = profile({
    glossary: [
      { term: '逐次通訳', translation: '交替传译' }, // zh(簡体字専用字)
      { term: '同時翻訳', translation: '同声传译' },
      { term: '仮想デバイス', translation: '虚拟设备' },
      { term: 'Google Meet', translation: 'Google Meet' }, // latin=全ターゲット共通
      { term: 'NKマーカー', translation: 'NK markers' }, // en
      { term: '発話ログ', translation: '発話記録' } // ja(かな無しでも簡体字なし=保持)
    ]
  })

  it('ja向けには簡体字専用字を含むzh訳語を除外する(序盤の中国語化=実地2026-08-08の根治)', () => {
    const section = profilePromptSection(polluted, 2_000, 'ja')
    expect(section).not.toContain('交替传译')
    expect(section).not.toContain('虚拟设备')
    expect(section).toContain('Google Meet')
    expect(section).toContain('発話記録')
  })

  it('zh向けにはzh訳語を保持し、かなを含む訳語を除外する', () => {
    const withKana = profile({
      glossary: [
        { term: 'budget', translation: '予算のレビュー' },
        { term: '逐次通訳', translation: '交替传译' }
      ]
    })
    const section = profilePromptSection(withKana, 2_000, 'zh')
    expect(section).toContain('交替传译')
    expect(section).not.toContain('予算のレビュー')
  })

  it('en向けにはかな・漢字を含む訳語を除外しlatin訳語だけ残す', () => {
    const section = profilePromptSection(polluted, 2_000, 'en')
    expect(section).toContain('NK markers')
    expect(section).not.toContain('交替传译')
    expect(section).not.toContain('発話記録')
  })

  // D-8/CORE-5(監査 2026-09-29): 旧実装は ja/zh/en しか扱わず、ko・es 等へは日本語・中国語の訳語を
  // 「必ず使う用語」として混ぜていた(2026-08-08 の zh 汚染と同じ型)
  it('ko向けにはかなを含む訳語を除外し、ハングルの訳語を保持する', () => {
    const mixed = profile({
      glossary: [
        { term: 'budget', translation: '予算のレビュー' },
        { term: 'review', translation: '검토' },
        { term: 'Google Meet', translation: 'Google Meet' }
      ]
    })
    const section = profilePromptSection(mixed, 2_000, 'ko')
    expect(section).toContain('검토')
    expect(section).toContain('Google Meet')
    expect(section).not.toContain('予算のレビュー')
  })

  it('es向けにはかな・漢字・ハングルを含む訳語を除外し、ラテン文字の訳語だけ残す', () => {
    const mixed = profile({
      glossary: [
        { term: 'budget', translation: '予算のレビュー' },
        { term: 'review', translation: '검토' },
        { term: 'meeting', translation: '会议' },
        { term: 'review', translation: 'revisión' }
      ]
    })
    const section = profilePromptSection(mixed, 2_000, 'es')
    expect(section).toContain('revisión')
    expect(section).not.toContain('予算のレビュー')
    expect(section).not.toContain('검토')
    expect(section).not.toContain('会议')
  })

  it('ターゲット未指定(従来呼び出し)はフィルタしない', () => {
    const section = profilePromptSection(polluted, 2_000)
    expect(section).toContain('交替传译')
  })
})

/**
 * R23/CORE-5: 言語ペアのハードコード撤廃(T76監査[高]の指摘)。
 * 旧実装は `stylePairs: Array<{ja, en}>` で、蒸留プロンプトも「ja→enのペア」を要求しており
 * **非既定ペア(zh→ja等)で壊れていた**。
 */
describe('R23/CORE-5 スタイル例の言語非依存化', () => {
  it('旧形式{ja,en}のprofile.jsonを読み込み時に{source,target}へ移行する', () => {
    const dir = mkdtempSync(join(tmpdir(), 'profile-migrate-'))
    try {
      writeFileSync(
        join(dir, 'profile.json'),
        JSON.stringify({
          glossary: [{ term: '蒸留', translation: 'distillation' }],
          stylePairs: [{ ja: 'お願いします', en: 'Thank you in advance.' }],
          topics: ['既存の会議'],
          updatedAt: 1
        }),
        'utf8'
      )
      // 既存ユーザーの蓄積を捨てない(空プロファイルへ落とさない)
      expect(loadProfile(dir).stylePairs).toEqual([
        { source: 'お願いします', target: 'Thank you in advance.' }
      ])
      expect(loadProfile(dir).topics).toEqual(['既存の会議'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('非既定ペア(zh→ja)でも、その言語で抽出するようプロンプトへ指示する', async () => {
    const create = vi.fn().mockResolvedValue({
      choices: [
        {
          message: {
            content: '{"glossary":[],"stylePairs":[{"source":"我们开始","target":"始めましょう"}],"topic":"中国語会議"}'
          }
        }
      ]
    })

    const result = await distillProfile(fakeLlmForLangs(create), '# Minutes', EMPTY_PROFILE, {
      source: 'zh',
      target: 'ja'
    })

    const system = (create.mock.calls[0][0] as { messages: Array<{ content: string }> }).messages[0]
      .content
    expect(system).toContain('中文')
    expect(system).toContain('日本語')
    expect(system).not.toContain('ja→en')
    expect(result.stylePairs).toEqual([{ source: '我们开始', target: '始めましょう' }])
  })
})

const fakeLlmForLangs = (create: ReturnType<typeof vi.fn>): Llm =>
  ({
    client: { chat: { completions: { create } } },
    fastModel: 'fast-test',
    qualityModel: 'quality-test',
    label: 'test',
    local: false
  }) as unknown as Llm
