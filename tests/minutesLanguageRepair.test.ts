import { describe, expect, it } from 'vitest'
import { repairMinutesProse, MinutesLanguageRepairError } from '../src/main/pipeline/minutes/MinutesLanguageRepair'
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
    expect(output).toEqual({ ...input, sections: [{ ...input.sections[0], summary: japanese }], actions: [{ ...input.actions[0], text: japanese }] })
    expect(input).toEqual(before)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ text: english, targetLang: 'ja', mode: 'subtitle', context: '' })
    expect(calls[0].sourceLang).toBeUndefined()
    await repairMinutesProse(output, 'ja', originals, provider)
    expect(calls).toHaveLength(1)
  })

  it('根拠にある引用語を保持し、別の根拠の引用語で架空の帰属を隠さない', async () => {
    const term = 'State of the Art Speech Recognition'
    const overview = `The proposal for "${term}" was withdrawn.`
    const fixed = `「${term}」の採用案は撤回された。`
    const source = new Map([['N0', `We withdrew ${term}.`], ['N1', english]])
    const { calls, provider } = translator(fixed)
    expect(await repairMinutesProse({ overview, checks: [] }, 'ja', source, provider)).toEqual({ overview: fixed, checks: [] })
    await expect(repairMinutesProse({ overview: '予算を検討した。', checks: [{ statement: overview, sourceIds: ['N1'] }] }, 'ja', source, provider)).rejects.toBeInstanceOf(MinutesLanguageRepairError)
    expect(calls).toHaveLength(1)
    await expect(repairMinutesProse({ overview, checks: [] }, 'ja', source, translator('採用案は撤回された。').provider)).rejects.toBeInstanceOf(MinutesLanguageRepairError)
  })

  it.each(['', english])('空または未修復の応答を成功扱いしない (%s)', async output => {
    await expect(repairMinutesProse(draft(), 'ja', originals, translator(output).provider)).rejects.toThrow('Minutes prose language repair failed')
  })

  it('上限超過は切捨てや翻訳開始をせず失敗する', async () => {
    const { calls, provider } = translator()
    const input = { actions: Array.from({ length: config.liveMinutes.languageRepairMaxFields + 1 }, () => ({ text: english, evidenceIds: ['E1'] })) }
    await expect(repairMinutesProse(input, 'ja', originals, provider)).rejects.toBeInstanceOf(MinutesLanguageRepairError)
    expect(calls).toHaveLength(0)
  })

  it('待機中の取消を同じsignalへ伝え、次のfieldを開始しない', async () => {
    const controller = new AbortController()
    let started = 0, aborted = 0
    const provider: Translator = { name: 'public-fake', async *translateStream(request) {
      started++
      expect(request.signal).toBe(controller.signal)
      await new Promise<void>((_, reject) => request.signal!.addEventListener('abort', () => { aborted++; reject(new Error('private provider detail must not escape')) }, { once: true }))
      yield japanese
    } }
    const pending = repairMinutesProse({ ...draft(), actions: [{ text: 'The launch date is undecided.', evidenceIds: ['E1'] }] }, 'ja', originals, provider, controller.signal)
    controller.abort()
    await expect(pending).rejects.toThrow('Minutes prose language repair failed')
    expect({ started, aborted }).toEqual({ started: 1, aborted: 1 })
    await expect(repairMinutesProse(draft(), 'ja', originals, provider, controller.signal)).rejects.toBeInstanceOf(MinutesLanguageRepairError)
    expect(started).toBe(1)
  })
})
