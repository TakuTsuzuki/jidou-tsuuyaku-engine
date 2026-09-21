import { describe, expect, it } from 'vitest'
import { DetailedMinutesGenerator, MinutesGenerationCache } from '../src/main/pipeline/minutes/DetailedMinutesGenerator'
import type { MeetingBrief, TranscriptSegment } from '../src/shared/types'

const brief: MeetingBrief = {
  agenda: '協業計画',
  participants: '当社: 小澤 / タカラバイオ: 楓',
  myRole: '当社',
  glossary: []
}

function segment(
  id: string,
  speaker: string,
  text: string,
  startMs: number
): TranscriptSegment {
  return { id, speaker, lang: 'ja', text, isFinal: true, startMs }
}

describe('S49-3 エクスポート用詳細議事録', () => {
  it('根拠ID付きの議題・要約・決定・action・推定話者を長文Markdownへ編集する', async () => {
    const source = [
      segment('s1', 'S1', '楓さん、パッケージ型で進める形で大丈夫ですか？', 0),
      segment('s2', 'S2', 'それでいいです。パッケージ型で進めましょう。', 1_000),
      segment('s3', 'me', '小澤が金曜日までに提案書を作成して送付します。', 2_000),
      // 自動文字起こしの重複。詳細生成には一度しか入れない。
      segment('s4', 'me', '小澤が金曜日までに提案書を作成して送付します', 3_000)
    ]
    const calls: Array<{ messages: Array<{ role: string; content: string }> }> = []
    const create = async (request: { messages: Array<{ role: string; content: string }> }) => {
      calls.push(request)
      return {
        choices: [{
          message: {
            content: JSON.stringify({
              sections: [{
                title: 'サービス形態の合意',
                summary: '一気通貫のパッケージ型で協業を進める方針を確認し、後続の提案書作成まで具体化した。',
                evidenceIds: ['E1', 'E2', 'E3'],
                details: [
                  { text: '楓がパッケージ型で進めることに同意した。', speaker: '楓', evidenceIds: ['E1', 'E2'] },
                  { text: '小澤は提案書の作成と送付を担当する。', speaker: '小澤', evidenceIds: ['E3'] }
                ]
              }],
              decisions: [{ text: 'パッケージ型で進める。', speaker: '楓', evidenceIds: ['E1', 'E2'] }],
              actions: [{ text: '提案書を作成して送付する。', speaker: '小澤', owner: '小澤', deadline: '金曜日', evidenceIds: ['E3'] }],
              participants: [
                { name: '楓', organization: 'タカラバイオ', role: '担当者', evidenceIds: ['E1', 'E2'] },
                { name: '実在しない人', organization: '架空社', role: '社長', evidenceIds: ['E3'] }
              ]
            })
          }
        }]
      }
    }
    const llm = {
      local: true,
      fastModel: 'fake-fast',
      qualityModel: 'fake-quality',
      client: { chat: { completions: { create } } }
    }

    const markdown = await new DetailedMinutesGenerator(llm as never).generate(source, brief, 'ja')

    expect(calls).toHaveLength(1)
    expect(calls[0].messages.at(-1)?.content.match(/提案書を作成/g)).toHaveLength(1)
    expect(markdown).toContain('## 🎯 Next Action（最重要）')
    expect(markdown).toContain('## ✅ 決定事項')
    expect(markdown).toContain('## 📋 概要')
    expect(markdown).toContain('### サービス形態の合意')
    expect(markdown).toContain('楓（推定）')
    expect(markdown).toContain('担当: 小澤（推定） / 期限: 金曜日')
    expect(markdown).toContain('<!-- sources: s1, s2 -->')
    expect(markdown).not.toContain('実在しない人')
  })

  it('不正な根拠IDとチャンク失敗を明示し、原文を議事録へ混ぜない', async () => {
    const source = [
      segment('real-1', 'S1', '実在する最初の発言。', 0),
      segment('real-2', 'S2', `長い発言の先頭。${'根拠の本文。'.repeat(800)}長い発言の末尾。`, 1_000)
    ]
    let calls = 0
    const create = async () => {
      calls += 1
      if (calls > 1) throw new Error('injected failure')
      return {
        choices: [{ message: { content: JSON.stringify({
          sections: [{
            title: '架空の結論',
            summary: '存在しない内容。',
            evidenceIds: ['E999'],
            details: []
          }],
          decisions: [{ text: '架空の決定。', speaker: '架空の人', evidenceIds: ['E999'] }]
        }) } }]
      }
    }
    const llm = {
      local: true,
      fastModel: 'fake-fast',
      qualityModel: 'fake-quality',
      client: { chat: { completions: { create } } }
    }

    const markdown = await new DetailedMinutesGenerator(llm as never).generate(source, brief, 'ja')

    expect(calls).toBeGreaterThan(1)
    expect(markdown).not.toContain('架空の結論')
    expect(markdown).not.toContain('架空の決定')
    expect(markdown).not.toContain('実在する最初の発言。')
    expect(markdown).toContain('要約できませんでした')
    expect(markdown).not.toContain('長い発言の先頭。')
    expect(markdown).not.toContain('長い発言の末尾。')
    expect(markdown).toContain('<!-- sources: real-1, real-2 -->')
  })
})

describe('S74-1 構造化議事録', () => {
  it('CORE-5: zh の根拠 ID 付き構造と Markdown を同時に返す', async () => {
    const create = async () => ({ choices: [{ message: { content: JSON.stringify({
      sections: [{ title: '交付方案', summary: '团队确认周五交付。', evidenceIds: ['E1'], details: [] }],
      actions: [{ text: '确认交付内容。', speaker: 'S1', owner: 'S1', deadline: '周五', evidenceIds: ['E1'] }],
      decisions: [{ text: '周五交付。', speaker: 'S1', evidenceIds: ['E1'] }],
      questions: [],
      participants: [{ name: '王小明', organization: '合作方', role: '负责人', evidenceIds: ['E1'] }]
    }) } }] })
    const generator = new DetailedMinutesGenerator({
      local: true, qualityModel: 'fake', client: { chat: { completions: { create } } }
    } as never)
    const source: TranscriptSegment[] = [{
      id: 'zh-1', speaker: 'S1', lang: 'zh', text: '我们周五交付，由王小明确认内容。', isFinal: true, startMs: 0
    }]

    const result = await generator.generateStructured(source, { ...brief, agenda: '交付方案' }, 'zh')

    expect(result.markdown).toContain('团队确认周五交付。')
    expect(result.structured.sections[0]).toMatchObject({ title: '交付方案', evidenceIds: ['E1'] })
    expect(result.structured.actions[0]).toMatchObject({ text: '确认交付内容。', evidenceIds: ['E1'] })
    expect(result.structured.evidenceIds).toEqual(['E1'])
  })
})


describe('S49 mixed-language recovery', () => {
  it.each([false, true])('誤言語を一度再生成し、失敗を成功cacheへ入れない（再失敗=%s）', async (alwaysWrong) => {
    let calls = 0
    const foreign = 'The speaker explained the whole project in detail.'
    const create = async () => ({ choices: [{ message: { content: JSON.stringify({ sections: [{
      title: '計画の説明', summary: ++calls === 1 || alwaysWrong ? foreign : '計画全体の構成を説明した。', evidenceIds: ['E1'], details: []
    }] }) } }] })
    const generator = new DetailedMinutesGenerator({ local: true, qualityModel: 'fake', client: { chat: { completions: { create } } } } as never)
    const source = [segment('source-en', 'S1', foreign, 0)]
    const result = await generator.generate(source, brief, 'ja')
    expect(calls).toBe(2)
    expect(result).not.toContain(foreign)
    expect(result).toContain(alwaysWrong ? '要約できませんでした' : '計画全体の構成を説明した。')
    await generator.generate(source, brief, 'ja')
    expect(calls).toBe(alwaysWrong ? 4 : 2)
  })
})

it('S49 再訪後に同じ決定を再採用した原発言を重複として消さない', async () => {
  const source = [segment('first', 'S1', '十月一日に公開することで合意しました。', 0),
    segment('withdrawal', 'S2', '十月一日公開は撤回します。', 300_000),
    segment('reinstated', 'S1', '十月一日に公開することで合意しました。', 600_000)]
  const create = async () => ({ choices: [{ message: { content: '{}' } }] })
  const generator = new DetailedMinutesGenerator({ local: true, qualityModel: 'fake', client: { chat: { completions: { create } } } } as never)
  const { evidence } = await generator.generateDocument(source, brief, 'ja')
  expect(evidence.map(e => e.segmentId)).toEqual(['first', 'withdrawal', 'reinstated'])
})


it.each(['language-first', 'coverage-first'])('S49 言語修正と不足根拠補完の指示を累積して一度ずつ行える（%s）', async (order) => {
  const calls: string[] = []
  const reply = (summary: string, ids: string[]) => ({ choices: [{ message: { content: JSON.stringify({
    sections: [{ title: '計画', summary, evidenceIds: ids, details: [] }]
  }) } }] })
  const create = async (request: { messages: Array<{ content: string }> }) => {
    const prompt = request.messages.at(-1)!.content
    calls.push(prompt)
    if (order === 'language-first') {
      if (calls.length === 1) return reply('The plan is ready for review.', ['E1', 'E2'])
      if (calls.length === 2) return reply('計画を確認した。', ['E1'])
    } else {
      if (calls.length === 1) return reply('計画を確認した。', ['E1'])
      if (calls.length === 2) return reply('The budget is not approved.', ['E2'])
    }
    const system = request.messages[0].content
    const original = JSON.parse(prompt).evidence as Array<{ evidenceId: string; text: string }>
    // The fake needs both repairs to produce a complete target-language answer from the actual input.
    if (!system.includes('Rewrite all prose in 日本語')) return reply('The budget is not approved.', original.map(entry => entry.evidenceId))
    if (!system.includes('missing substantive evidence IDs: E2')) return { choices: [{ message: { content: JSON.stringify({ sections: [] }) } }] }
    return reply(original.filter(entry => entry.evidenceId === 'E2').map(entry => entry.text).join(' '), ['E2'])
  }
  const generator = new DetailedMinutesGenerator({ local: true, qualityModel: 'fake', client: { chat: { completions: { create } } } } as never)
  const source = [segment('one', 'S1', '計画を確認してください。', 0), segment('two', 'S1', '予算の承認は未完了です。', 1000)]
  const result = await generator.generateDocument(source, brief, 'ja')
  expect(calls).toHaveLength(3)
  expect(JSON.parse(calls[2]).evidence.map((entry: { evidenceId: string }) => entry.evidenceId)).toEqual(['E2', 'E1'])
  expect(result.document.sections.some(section => section.unavailable)).toBe(false)
  expect(result.document.sections.flatMap(section => section.evidenceIds).sort()).toEqual(['E1', 'E2'])
  expect(result.document.sections.flatMap(section => section.summaries)).toContain(source[1].text)
  await generator.generateDocument(source, brief, 'ja')
  expect(calls).toHaveLength(3)
})

it('S49 localは初回とcoverage補完の各draftをMTで一度修復し、言語目的のFM再要求をしない', async () => {
  let calls = 0
  const translated: string[] = []
  const translations: Record<string, string> = { 'The budget is approved.': '予算は承認された。', 'The launch date is undecided.': '発売日は未定である。' }
  const create = async (request: { messages: Array<{ content: string }> }) => {
    calls++
    const entry = JSON.parse(request.messages.at(-1)!.content).evidence[0]
    return { choices: [{ message: { content: JSON.stringify({ sections: [{ title: '計画', summary: entry.text, evidenceIds: [entry.evidenceId], details: [] }] }) } }] }
  }
  const minutesTranslator = { name: 'minutes-fake', async *translateStream(request: { text: string; signal?: AbortSignal }) {
    translated.push(request.text)
    expect(request.signal).toBeDefined()
    yield translations[request.text]
  } }
  const generator = new DetailedMinutesGenerator({ local: true, qualityModel: 'fake', client: { chat: { completions: { create } } } } as never,
    { minutesTranslator } as never)
  const source = [segment('one', 'S1', 'The budget is approved.', 0), segment('two', 'S1', 'The launch date is undecided.', 1000)]
  const result = await generator.generateDocument(source, brief, 'ja')
  expect(result.document.sections.some(section => section.unavailable)).toBe(false)
  expect(result.document.sections.flatMap(section => section.summaries)).toEqual(Object.values(translations))
  expect(result.evidence.map(entry => entry.text)).toEqual(source.map(entry => entry.text))
  expect(calls).toBe(2)
  expect(translated).toEqual(Object.keys(translations))
  await generator.generateDocument(source, brief, 'ja')
  expect(calls).toBe(2)
  expect(translated).toHaveLength(2)
})

it('S49 cloudへのprovider変更後はlocal修復を使わず既存の言語再生成を使う', async () => {
  let calls = 0, repairs = 0
  const create = async () => ({ choices: [{ message: { content: JSON.stringify({ sections: [{ title: '予算',
    summary: ++calls === 1 ? 'The budget is approved.' : '予算は承認された。', evidenceIds: ['E1'], details: [] }] }) } }] })
  const local = { local: true, qualityModel: 'fake', client: { chat: { completions: { create } } } } as never
  const generator = new DetailedMinutesGenerator(local, { minutesTranslator: { name: 'fake', async *translateStream() { repairs++; yield '予算は承認された。' } } } as never)
  generator.replaceLlm({ ...(local as object), local: false } as never)
  const result = await generator.generateDocument([segment('one', 'S1', 'The budget is approved.', 0)], brief, 'ja')
  expect(result.document.sections.some(section => section.unavailable)).toBe(false)
  expect(calls).toBe(2)
  expect(repairs).toBe(0)
})

it('S49 coverage draftのMT失敗は成功済み要約を保持し、FM言語再要求や成功cacheを増やさない', async () => {
  let calls = 0, repairs = 0
  const cache = new MinutesGenerationCache()
  const create = async () => ({ choices: [{ message: { content: JSON.stringify({ sections: [{ title: '予算',
    summary: ++calls === 1 ? '予算は未承認である。' : 'The launch date is undecided.', evidenceIds: [calls === 1 ? 'E1' : 'E2'], details: [] }] }) } }] })
  const generator = new DetailedMinutesGenerator({ local: true, qualityModel: 'fake', client: { chat: { completions: { create } } } } as never,
    { cache, minutesTranslator: { name: 'fake', async *translateStream() { repairs++; throw new Error('public fake MT failure'); yield '' } } })
  const result = await generator.generateDocument([segment('one', 'S1', 'The budget is not approved.', 0), segment('two', 'S1', 'The launch date is undecided.', 1000)], brief, 'ja')
  expect(result.document.sections.filter(section => !section.unavailable).flatMap(section => section.summaries)).toEqual(['予算は未承認である。'])
  expect(result.document.sections.filter(section => section.unavailable).flatMap(section => section.evidenceIds)).toEqual(['E2'])
  expect({ calls, repairs }).toEqual({ calls: 2, repairs: 1 })
  expect(cache.completed.size).toBe(0)
})


describe('S49: 部分失敗の境界', () => {
  it('一項目の翻訳失敗でも正常本文を保持し、次回は失敗翻訳だけ再試行する', async () => {
    let calls = 0, fail = true, translations = 0
    const llm = { local: true, qualityModel: 'fake', client: { chat: { completions: { create: async () => {
      calls++
      return { choices: [{ message: { content: JSON.stringify({ sections: [
        { title: '予算', summary: '予算を確認した。', evidenceIds: ['E1'] },
        { title: '納期', summary: 'The team confirmed the delivery schedule.', evidenceIds: ['E2'] }
      ] }) } }] }
    } } } } }
    const minutesTranslator = { name: 'fake', async *translateStream() { translations++; if (fail) throw new Error('temporary'); yield '納期を確認した。' } }
    const generator = new DetailedMinutesGenerator(llm as never, { minutesTranslator })
    const source = [segment('a', 'S1', '予算を確認します。', 0), segment('b', 'S1', '納期を確認します。', 1)]
    const first = await generator.generateDocument(source, brief, 'ja')
    expect(first.document.sections.filter(s => !s.unavailable).map(s => s.summaries).flat()).toContain('予算を確認した。')
    expect(first.document.sections.find(s => s.unavailable)?.evidenceIds).toEqual(['E2'])
    fail = false
    const second = await generator.generateDocument(source, brief, 'ja')
    expect(second.document.sections.some(s => s.unavailable)).toBe(false)
    expect(calls).toBe(1)
    expect(translations).toBe(2)
  })
  it('無効な参照の異言語項目は正常要約を巻き込まず翻訳もしない', async () => {
    let translations = 0
    const llm = { local: true, qualityModel: 'fake', client: { chat: { completions: { create: async () => ({ choices: [{ message: { content: JSON.stringify({ sections: [{ title: '予算', summary: '予算を確認した。', evidenceIds: ['E1'] }], actions: [{text: 'The team should prepare the proposal.', evidenceIds: ['FAKE']}] }) } }] }) } } } }
    const minutesTranslator = { name: 'fake', async *translateStream() { translations++; throw new Error('unused'); yield '' } }
    const result = await new DetailedMinutesGenerator(llm as never, { minutesTranslator }).generateDocument([segment('a', 'S1', '予算を確認します。', 0)], brief, 'ja')
    expect(result.document.sections.some(s => s.unavailable)).toBe(false)
    expect(translations).toBe(0)
  })
  it('本文detailだけが成功した場合も標準表示し、失敗summaryの参照を被覆に数えない', async () => {
    const llm = { local: true, qualityModel: 'fake', client: { chat: { completions: { create: async () => ({ choices: [{ message: { content: JSON.stringify({ sections: [{ title: '条件', summary: 'The team reviewed all conditions.', evidenceIds: ['E1','E2'], details: [{text: '予算を確認した。', evidenceIds: ['E1']}] }] }) } }] }) } } } }
    const minutesTranslator = { name: 'fake', async *translateStream() { throw new Error('temporary'); yield '' } }
    const generator = new DetailedMinutesGenerator(llm as never, { minutesTranslator })
    const source = [segment('a','S1','予算を確認します。',0),segment('b','S1','納期を確認します。',1)]
    const result = await generator.generateDocument(source, brief, 'ja')
    expect(result.document.sections.find(s => s.unavailable)?.evidenceIds).toEqual(['E2'])
    expect(await generator.generate(source, brief, 'ja', 'standard')).toContain('予算を確認した。')
  })
})

it('S49: 不足が減る間だけ元文脈で補完を続け、三回以上でも全根拠を保持する', async () => {
  let calls = 0
  const create = async (request: any) => {
    const input = JSON.parse(request.messages.at(-1).content).evidence
    expect(input).toHaveLength(3)
    const entry = input[0]
    calls++
    return {choices:[{message:{content:JSON.stringify({sections:[{title:entry.text,summary:entry.text,evidenceIds:[entry.evidenceId]}]})}}]}
  }
  const generator = new DetailedMinutesGenerator({local:true,qualityModel:'fake',client:{chat:{completions:{create}}}} as never)
  const source = ['予算を確認した。','納期を確認した。','担当者を確認した。'].map((text,i)=>segment(String(i),'S1',text,i))
  const result = await generator.generateDocument(source, brief, 'ja')
  expect(result.document.sections.some(s=>s.unavailable)).toBe(false)
  expect(calls).toBe(3)
})

it('S49 1fieldのMT失敗で正常sectionを捨てず、次回は失敗MTだけ再試行する', async () => {
  let calls = 0, retry = false
  const translated: string[] = [], cache = new MinutesGenerationCache()
  const raw = { sections: [
    { title: '予算', summary: '予算は未承認である。', evidenceIds: ['E1'], details: [] },
    { title: '発売', summary: 'The launch date is undecided.', evidenceIds: ['E2'], details: [] }
  ] }
  const generator = new DetailedMinutesGenerator({ local: true, qualityModel: 'fake', client: { chat: { completions: { create: async () => {
    calls++; return { choices: [{ message: { content: JSON.stringify(raw) } }] }
  } } } } } as never, { cache, minutesTranslator: { name: 'fake', async *translateStream(request) {
    translated.push(request.text)
    if (!retry) throw new Error('public MT failure')
    yield '発売日は未定である。'
  } } })
  const source = [segment('public1', 'S1', 'The budget is not approved.', 0), segment('public2', 'S1', 'The launch date is undecided.', 1000)]
  const first = await generator.generateDocument(source, brief, 'ja')
  expect(first.document.sections.filter(section => !section.unavailable).flatMap(section => section.summaries)).toEqual(['予算は未承認である。'])
  expect(first.document.sections.filter(section => section.unavailable).flatMap(section => section.evidenceIds)).toEqual(['E2'])
  expect(first.document.incompleteEvidenceIds).toEqual(['E2'])
  expect(calls).toBe(1)
  retry = true
  const second = await generator.generateDocument(source, brief, 'ja')
  expect(second.document.sections.some(section => section.unavailable)).toBe(false)
  expect(second.document.incompleteEvidenceIds ?? []).toEqual([])
  expect(second.document.sections.flatMap(section => section.summaries)).toEqual(['予算は未承認である。', '発売日は未定である。'])
  expect(calls).toBe(1)
  expect(translated).toEqual(['The launch date is undecided.', 'The launch date is undecided.'])
})

it('S49 不正根拠項目を言語処理前に除き、正常要約の完成を妨げない', async () => {
  let calls = 0, repairs = 0
  const raw = { sections: [{ title: '予算', summary: '予算は未承認である。', evidenceIds: ['E1'], details: [] }],
    actions: [{ text: 'The team will approve the budget.', evidenceIds: ['UNKNOWN'], speaker: 'S1', owner: 'S1', deadline: '' }] }
  const generator = new DetailedMinutesGenerator({ local: true, qualityModel: 'fake', client: { chat: { completions: { create: async () => {
    calls++; return { choices: [{ message: { content: JSON.stringify(raw) } }] }
  } } } } } as never, { minutesTranslator: { name: 'fake', async *translateStream() { repairs++; throw new Error('must not translate invalid reference') } } })
  const result = await generator.generateDocument([segment('public1', 'S1', 'The budget is not approved.', 0)], brief, 'ja')
  expect(result.document.sections.some(section => section.unavailable)).toBe(false)
  expect(result.document.sections.flatMap(section => section.summaries)).toEqual(['予算は未承認である。'])
  expect(result.document.actions).toEqual([])
  expect(result.document.incompleteEvidenceIds ?? []).toEqual([])
  expect({ calls, repairs }).toEqual({ calls: 1, repairs: 0 })
})

it('S49 本文の翻訳失敗と無関係な不足根拠の補完を分け、失敗は完成扱いしない', async () => {
  let calls = 0
  const raw = { sections: [
    { title: '予算', summary: '予算は未承認である。', evidenceIds: ['E1'], details: [] },
    { title: '発売', summary: 'The launch date is undecided.', evidenceIds: ['E2'], details: [] }
  ] }
  const generator = new DetailedMinutesGenerator({ local: true, qualityModel: 'fake', client: { chat: { completions: { create: async () => {
    calls++; return { choices: [{ message: { content: JSON.stringify(calls === 1 ? raw : { sections: [{ title: '資料', summary: '資料を共有する。', evidenceIds: ['E3'], details: [] }] }) } }] }
  } } } } } as never, { minutesTranslator: { name: 'fake', async *translateStream() { throw new Error('public MT failure') } } })
  const source = [segment('public1', 'S1', 'The budget is not approved.', 0), segment('public2', 'S1', 'The launch date is undecided.', 1000), segment('public3', 'S1', 'We will share the materials.', 2000)]
  const result = await generator.generateDocument(source, brief, 'ja')
  expect(calls).toBe(2)
  expect(result.document.sections.filter(section => !section.unavailable).flatMap(section => section.summaries)).toEqual(['予算は未承認である。', '資料を共有する。'])
  expect(result.document.sections.filter(section => section.unavailable).flatMap(section => section.evidenceIds)).toEqual(['E2'])
  expect(result.document.incompleteEvidenceIds).toEqual(['E2'])
})

it('S49 actionだけの翻訳失敗も、要約が全根拠を覆っていても未処理として保持する', async () => {
  const raw = { sections: [{ title: '予算', summary: '予算を確認するが、まだ未承認である。', evidenceIds: ['E1'], details: [] }],
    actions: [{ text: 'The team will review the budget.', evidenceIds: ['E1'], owner: 'S1', speaker: 'S1', deadline: '' }] }
  const generator = new DetailedMinutesGenerator({ local: true, qualityModel: 'fake', client: { chat: { completions: { create: async () => ({ choices: [{ message: { content: JSON.stringify(raw) } }] }) } } } } as never,
    { minutesTranslator: { name: 'fake', async *translateStream() { throw new Error('public MT failure') } } })
  const result = await generator.generateDocument([segment('public1', 'S1', 'The team will review the budget; it is not approved.', 0)], brief, 'ja')
  expect(result.document.sections.some(section => section.unavailable)).toBe(false)
  expect(result.document.actions).toEqual([])
  expect(result.document.incompleteEvidenceIds).toEqual(['E1'])
})

it('S49 原文にない参加者と根拠が支持しないactionはMTへ渡さず未完了にも数えない', async () => {
  let calls = 0, repairs = 0
  const raw = { sections: [{ title: '予算', summary: '予算は未承認である。', evidenceIds: ['E1'], details: [] }],
    participants: [{ name: 'Invented person', organization: '', role: 'The owner is undecided.', evidenceIds: ['E1'] }],
    actions: [{ text: 'The team will approve the budget.', evidenceIds: ['E1'], owner: 'S1', speaker: 'S1', deadline: '' }] }
  const generator = new DetailedMinutesGenerator({ local: true, qualityModel: 'fake', client: { chat: { completions: { create: async () => {
    calls++; return { choices: [{ message: { content: JSON.stringify(raw) } }] }
  } } } } } as never, { minutesTranslator: { name: 'fake', async *translateStream() { repairs++; throw new Error('must not translate inadmissible item') } } })
  const result = await generator.generateDocument([segment('public1', 'S1', 'The budget is not approved.', 0)], brief, 'ja')
  expect(result.document.sections.some(section => section.unavailable)).toBe(false)
  expect(result.document.sections.flatMap(section => section.summaries)).toEqual(['予算は未承認である。'])
  expect(result.document.participants).toEqual([])
  expect(result.document.actions).toEqual([])
  expect(result.document.incompleteEvidenceIds ?? []).toEqual([])
  expect({ calls, repairs }).toEqual({ calls: 1, repairs: 0 })
})

it('S49 無進捗補完を次exportで再試行しても保存rawは膨らまず正常部分を再利用する', async () => {
  let calls = 0, repairs = 0
  const cache = new MinutesGenerationCache()
  const raw = { sections: [{ title: '予算', summary: '予算は未承認である。', evidenceIds: ['E1'], details: [] }] }
  const generator = new DetailedMinutesGenerator({ local: true, qualityModel: 'fake', client: { chat: { completions: { create: async () => {
    calls++; return { choices: [{ message: { content: JSON.stringify(raw) } }] }
  } } } } } as never, { cache, minutesTranslator: { name: 'fake', async *translateStream() { repairs++; throw new Error('Japanese content requires no MT') } } })
  const source = [segment('public1', 'S1', 'The budget is not approved.', 0), segment('public2', 'S1', 'The launch date is undecided.', 1000)]
  for (let attempt = 1; attempt <= 3; attempt++) {
    const result = await generator.generateDocument(source, brief, 'ja')
    expect(result.document.sections.filter(section => !section.unavailable).flatMap(section => section.summaries)).toEqual(['予算は未承認である。'])
    expect(result.document.sections.filter(section => section.unavailable).flatMap(section => section.evidenceIds)).toEqual(['E2'])
    expect([...cache.drafts.values()].reduce((count, drafts) => count + drafts.length, 0)).toBe(1)
    expect(calls).toBe(attempt + 1)
  }
  expect(cache.completed.size).toBe(0)
  expect(repairs).toBe(0)
})
