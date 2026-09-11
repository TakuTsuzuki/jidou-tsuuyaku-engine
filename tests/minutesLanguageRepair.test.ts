import { describe, expect, it } from 'vitest'
import { repairMinutesProse } from '../src/main/pipeline/minutes/MinutesLanguageRepair'
import type { Translator, TranslateRequest } from '../src/main/pipeline/translate/Translator'
import { config } from '../src/main/config'

const english = 'The budget is not approved.'
const japanese = '予算は承認されていない。'
const originals = new Map([['E1', english]])
const draft = () => ({ sections: [{ title: '予算', summary: english, evidenceIds: ['E1'], details: [] }] })
function translator(output = japanese) {
  const calls: TranslateRequest[] = []
  const provider: Translator = { name: 'public-fake', async *translateStream(request) { calls.push(request); yield output } }
  return { calls, provider }
}

describe('S49 generated prose language repair', () => {
  it('既知proseだけを修復し、同文を共有して原文・metadata・未知のtextを変更しない', async () => {
    const { calls, provider } = translator()
    const input = { ...draft(), actions: [{ text: english, speaker: 'Alice', owner: 'Mika', deadline: 'October 15', evidenceIds: ['E1'] }],
      evidence: [{ text: english, evidenceId: 'E1' }], extra: [{ text: english }], participants: [{ name: 'Alice', organization: 'The Team', role: 'The reviewer is undecided.', evidenceIds: ['UNKNOWN'] }] }
    const before = structuredClone(input)
    const output = await repairMinutesProse(input, 'ja', originals, provider)
    expect(output).toEqual({ draft: { ...input, sections: [{ ...input.sections[0], summary: japanese }], actions: [{ ...input.actions[0], text: japanese }] }, failures: [] })
    expect(input).toEqual(before)
    expect(calls).toHaveLength(2)
    expect(calls[0]).toMatchObject({ text: english, targetLang: 'ja', mode: 'subtitle', context: '' })
    expect(calls[0].sourceLang).toBeUndefined()
    await repairMinutesProse(output.draft, 'ja', originals, provider)
    expect(calls).toHaveLength(2)
  })

  it('根拠にある引用語を保持し、別の根拠の引用失敗で正常overviewを失わない', async () => {
    const term = 'State of the Art Speech Recognition'
    const overview = `The proposal for "${term}" was withdrawn.`
    const fixed = `「${term}」の採用案は撤回された。`
    const source = new Map([['N0', `We withdrew ${term}.`], ['N1', english]])
    const { calls, provider } = translator(fixed)
    const translations = new Map<string, string>()
    expect(await repairMinutesProse({ overview, checks: [] }, 'ja', source, provider, undefined, { translations })).toEqual({ draft: { overview: fixed, checks: [] }, failures: [] })
    const result = await repairMinutesProse({ overview: '予算を検討した。', checks: [{ statement: overview, sourceIds: ['N1'] }] }, 'ja', source, provider, undefined, { translations })
    expect(result).toEqual({ draft: { overview: '予算を検討した。', checks: [{ sourceIds: ['N1'] }] }, failures: [{ field: 'checks[0].statement', evidenceIds: ['N1'], reason: 'quote' }] })
    expect(calls).toHaveLength(1)
    const missingQuote = await repairMinutesProse({ overview, checks: [] }, 'ja', source, translator('採用案は撤回された。').provider)
    expect(missingQuote).toMatchObject({ draft: { checks: [] }, failures: [{ field: 'overview', reason: 'quote' }] })
    expect(missingQuote.draft).not.toHaveProperty('overview')
  })

  it.each(['', english])('空または未修復の応答を成功扱いせず、そのfieldだけを除く (%s)', async output => {
    const result = await repairMinutesProse(draft(), 'ja', originals, translator(output).provider)
    expect(result).toEqual({ draft: { sections: [{ title: '予算', evidenceIds: ['E1'], details: [] }] },
      failures: [{ field: 'sections[0].summary', evidenceIds: ['E1'], reason: 'language' }] })
  })

  it('一部MT失敗でも正常section/overview/checkを保持し、同文失敗を再要求しない', async () => {
    const bad = 'The launch date is undecided.'
    const calls: string[] = []
    const cause = new Error('private provider payload')
    const failures: Array<{ reason: string; cause?: Error }> = []
    const input = { ...draft(), overview: japanese, checks: [{ statement: japanese, sourceIds: ['E1'] }],
      actions: [{ text: bad, evidenceIds: ['E1'] }], questions: [{ text: bad, evidenceIds: ['E1'] }] }
    const result = await repairMinutesProse(input, 'ja', originals, { name: 'fake', async *translateStream(request) {
      calls.push(request.text)
      if (request.text === bad) throw cause
      yield japanese
    } }, undefined, { onFailure: (failure, error) => failures.push({ reason: failure.reason, cause: error }) })
    expect(result.draft).toEqual({ ...input, sections: [{ ...input.sections[0], summary: japanese }], actions: [{ evidenceIds: ['E1'] }], questions: [{ evidenceIds: ['E1'] }] })
    expect(result.failures).toEqual([{ field: 'actions[0].text', evidenceIds: ['E1'], reason: 'provider' }, { field: 'questions[0].text', evidenceIds: ['E1'], reason: 'provider' }])
    expect(calls).toEqual([english, bad])
    expect(failures.map(item => item.cause)).toEqual([cause, cause])
    expect(JSON.stringify(result)).not.toContain(cause.message)
    expect(input.actions[0].text).toBe(bad)
  })

  it('上限外fieldだけ未処理にし、それまでの成功と正常本文を保持する', async () => {
    const { calls, provider } = translator()
    const translations = new Map<string, string>()
    const input = { overview: japanese, actions: Array.from({ length: config.liveMinutes.languageRepairMaxFields + 1 }, (_, i) => ({ text: `${english} ${i}`, evidenceIds: ['E1'] })) }
    const result = await repairMinutesProse(input, 'ja', originals, provider, undefined, { translations })
    expect(calls).toHaveLength(config.liveMinutes.languageRepairMaxFields)
    expect(result.draft.overview).toBe(japanese)
    expect((result.draft.actions as Array<{ text?: string }>).slice(0, -1).every(action => action.text === japanese)).toBe(true)
    expect(result.failures).toEqual([{ field: `actions[${config.liveMinutes.languageRepairMaxFields}].text`, evidenceIds: ['E1'], reason: 'field-limit' }])
    const resumed = await repairMinutesProse(input, 'ja', originals, provider, undefined, { translations })
    expect(resumed.failures).toEqual([])
    expect(calls).toHaveLength(config.liveMinutes.languageRepairMaxFields + 1)
  })

  it('同sectionの生成本文だけを言語判定へ渡し、文脈が異なる同文翻訳を流用しない', async () => {
    const calls: TranslateRequest[] = []
    const translations = new Map<string, string>()
    const input = { sections: [
      { title: 'budget review', summary: 'The budget is not approved.', evidenceIds: ['E1'], details: [{ text: 'The board has delayed approval.', evidenceIds: ['E1'], speaker: 'metadata-only' }], secret: 'excluded-secret' },
      { title: 'budget review', summary: 'The budget has been approved.', evidenceIds: ['E1'], details: [] }
    ], evidence: [{ text: 'excluded-original' }], actions: [{ text: 'The launch is delayed.', evidenceIds: ['E1'] }] }
    const provider: Translator = { name: 'public-context-fake', async *translateStream(request) {
      calls.push(request)
      if (request.text === 'budget review') yield request.languageContext?.includes('not approved') ? '予算は未承認である。' : '予算は承認された。'
      else yield japanese
    } }
    const result = await repairMinutesProse(input, 'ja', originals, provider, undefined, { translations })
    expect(result.failures).toEqual([])
    expect((result.draft.sections as Array<{ title: string }>).map(section => section.title)).toEqual(['予算は未承認である。', '予算は承認された。'])
    const titles = calls.filter(call => call.text === 'budget review')
    expect(titles).toHaveLength(2)
    expect(titles[0].languageContext).toBe('budget review\nThe budget is not approved.\nThe board has delayed approval.')
    expect(titles[1].languageContext).toBe('budget review\nThe budget has been approved.')
    expect(calls.at(-1)?.languageContext).toBeUndefined()
    expect(JSON.stringify(calls)).not.toMatch(/excluded-|metadata-only/)
    await repairMinutesProse(input, 'ja', originals, provider, undefined, { translations })
    expect(calls).toHaveLength(6)
  })

  it('成功翻訳を会議cacheから再利用し、失敗だけを次回再試行して対象言語を区別する', async () => {
    const translations = new Map<string, string>(), calls: string[] = []
    const bad = 'The launch date is undecided.'
    let retry = false
    const provider: Translator = { name: 'fake', async *translateStream(request) {
      calls.push(`${request.targetLang}:${request.text}`)
      if (request.text === bad && !retry) throw new Error('first attempt failed')
      yield request.targetLang === 'zh' ? '预算尚未批准。' : request.text === bad ? '発売日は未定である。' : japanese
    } }
    const input = { ...draft(), actions: [{ text: bad, evidenceIds: ['E1'] }] }
    expect((await repairMinutesProse(input, 'ja', originals, provider, undefined, { translations })).failures).toHaveLength(1)
    retry = true
    expect((await repairMinutesProse(input, 'ja', originals, provider, undefined, { translations })).failures).toHaveLength(0)
    await repairMinutesProse({ sections: [{ title: '预算', summary: english, evidenceIds: ['E1'], details: [] }] }, 'zh', originals, provider, undefined, { translations })
    expect(calls).toEqual([`ja:${english}`, `ja:${bad}`, `ja:${bad}`, `zh:${english}`])
    expect(translations.size).toBe(3)
  })

  it('途中取消でも成功本文を返し、待機中と以後のfieldだけ未処理にする', async () => {
    const controller = new AbortController()
    let started = 0, aborted = 0
    const provider: Translator = { name: 'public-fake', async *translateStream(request) {
      started++
      expect(request.signal).toBe(controller.signal)
      if (started === 1) { yield japanese; return }
      await new Promise<void>((_, reject) => {
        request.signal!.addEventListener('abort', () => { aborted++; reject(new Error('private provider detail must not escape')) }, { once: true })
        queueMicrotask(() => controller.abort())
      })
      yield japanese
    } }
    const input = { ...draft(), actions: [{ text: 'The launch date is undecided.', evidenceIds: ['E1'] }], questions: [{ text: 'The owner is undecided.', evidenceIds: ['E1'] }] }
    const result = await repairMinutesProse(input, 'ja', originals, provider, controller.signal)
    expect(result.draft).toMatchObject({ sections: [{ summary: japanese }], actions: [{ evidenceIds: ['E1'] }], questions: [{ evidenceIds: ['E1'] }] })
    expect(result.failures.map(item => item.reason)).toEqual(['cancel', 'cancel'])
    expect({ started, aborted }).toEqual({ started: 2, aborted: 1 })
    expect((await repairMinutesProse(draft(), 'ja', originals, provider, controller.signal)).failures[0].reason).toBe('cancel')
    expect(started).toBe(2)
  })

  it.each(['apple-mt request timeout', 'translate-apple ready timeout'])('既存native timeoutを本文なし固定分類へ写像する (%s)', async message => {
    const result = await repairMinutesProse(draft(), 'ja', originals, { name: 'fake', async *translateStream() { throw new Error(message) } })
    expect(result.failures[0].reason).toBe('timeout')
    expect(JSON.stringify(result)).not.toContain(message)
  })

  it('nativeの型付き取消もcancelとして返し、診断callbackだけへcauseを保持する', async () => {
    const cause = Object.assign(new Error('Apple translation failed: cancelled (translate)'), { name: 'AppleTranslationError', code: 'cancelled', phase: 'translate' })
    let observed: Error | undefined
    const result = await repairMinutesProse(draft(), 'ja', originals, { name: 'fake', async *translateStream() { throw cause } }, undefined,
      { onFailure: (_failure, error) => { observed = error } })
    expect(result.failures[0].reason).toBe('cancel')
    expect(observed).toBe(cause)
    expect(JSON.stringify(result)).not.toContain('AppleTranslationError')
  })
})
