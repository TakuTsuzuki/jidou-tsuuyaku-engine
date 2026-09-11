import { describe, expect, it, vi } from 'vitest'
vi.mock('@edition/main', () => { throw new Error('Shared model configuration must not import an edition runtime') })
vi.mock('electron', () => { throw new Error('Pure minutes tests must not load Electron') })
import { LiveMinutesGenerator } from '../src/main/pipeline/minutes/LiveMinutesGenerator'
import { ContextStore } from '../src/main/pipeline/context/ContextStore'
import type { TranscriptSegment } from '../src/shared/types'

type Request = { messages: Array<{ role: string; content: string }> }
const segment = (id: string, text: string, startMs: number): TranscriptSegment =>
  ({ id, speaker: 'S1', lang: 'ja', text, isFinal: true, startMs })
const evidence = (request: Request): Array<{ evidenceId: string; segmentId: string; text: string }> =>
  JSON.parse(request.messages.at(-1)!.content).evidence.map((e: { evidenceId: string; text: string }) => ({ ...e, segmentId: e.text.match(/議題(\d+)/)?.[1] ?? e.evidenceId.slice(1) }))
function answer(request: Request) {
  return { sections: evidence(request).map(e => ({
    title: `議題${e.segmentId}`, synopsis: `要旨${e.segmentId}。`, summary: `経緯と結論${e.segmentId}。`,
    evidenceIds: [e.evidenceId], details: [{ text: `背景と論拠${e.segmentId}。`, speaker: 'S1', evidenceIds: [e.evidenceId] }]
  })) }
}
function fakeLlm(respond: (request: Request) => unknown = answer) {
  const calls: Request[] = []
  return { calls, llm: { local: true, fastModel: 'fake-fast', qualityModel: 'fake-quality',
    client: { chat: { completions: { create: async (request: Request) => {
      calls.push(request)
      return { choices: [{ message: { content: JSON.stringify(respond(request)) } }] }
    } } } }
  } }
}
const limits = { sourceChunkMaxChars: 110, sourceChunkMaxTokens: 200 }

describe('S49 whole-meeting topic minutes', () => {
  it('長い会議説明があっても原文の入力領域を残す', async () => {
    const { calls, llm } = fakeLlm()
    const store = new ContextStore()
    store.brief = { agenda: '議題の説明。'.repeat(300), participants: '', myRole: '', glossary: [] }
    store.addSegment(segment('1', '原文は欠落させない。', 0))
    await new LiveMinutesGenerator(llm as never, store).update('ja')
    expect(calls.flatMap(evidence).map(e => e.text)).toEqual(['原文は欠落させない。'])
    expect(calls[0].messages.at(-1)!.content.length).toBeLessThanOrEqual(1_000)
    expect(calls[0]).toMatchObject({ structuredOutput: 'minutes-v1', max_completion_tokens: 900 })
  })

  it('15話題を全モードで残し、粒度だけを切り替える（3/6/12件へ切らない）', async () => {
    const { calls, llm } = fakeLlm()
    const store = new ContextStore()
    for (let i = 0; i < 15; i++) store.addSegment(segment(String(i), `原文の議題${i}について議論。`, i * 60_000))
    const generator = new LiveMinutesGenerator(llm as never, store, limits)
    const concise = await generator.update('ja', 'concise')
    const count = calls.length
    const standard = await generator.update('ja', 'standard')
    const detailed = await generator.update('ja', 'detailed')
    expect(calls).toHaveLength(count)
    for (const live of [concise, standard, detailed]) {
      expect(live.points).toHaveLength(15)
      expect(live.points[0].text).toContain('議題0:')
      expect(live.points[7].text).toContain('議題7:')
      expect(live.points[14].text).toContain('議題14:')
    }
    expect(concise.points[0].text).toContain('要旨0')
    expect(concise.points[0].text).not.toContain('背景と論拠')
    expect(standard.points[0].text).toContain('経緯と結論0')
    expect(detailed.points[0].text).toContain('背景と論拠0')
    expect(calls.flatMap(evidence).map(e => e.segmentId)).toEqual(Array.from({ length: 15 }, (_, i) => String(i)))
  })

  it('到着順に依存せず冒頭・中盤・末尾を時系列で要約する', async () => {
    const { calls, llm } = fakeLlm()
    const store = new ContextStore()
    store.addSegment(segment('3', '最後の納期。', 120_000))
    store.addSegment(segment('1', '冒頭の予算。', 0))
    store.addSegment(segment('2', '中盤の技術。', 60_000))
    await new LiveMinutesGenerator(llm as never, store, limits).update('ja')
    expect(calls.flatMap(evidence).map(e => e.segmentId)).toEqual(['1', '2', '3'])
  })

  it('未変更chunkを再利用し、生成済みの文を入力へ戻さない', async () => {
    const { calls, llm } = fakeLlm()
    const store = new ContextStore()
    store.addSegment(segment('1', '冒頭で予算を議論した。', 0))
    const generator = new LiveMinutesGenerator(llm as never, store, limits)
    await generator.update('ja')
    calls.length = 0
    store.addSegment(segment('2', '最後に納期を決定した。', 60_000))
    await generator.update('ja')
    expect(calls.flatMap(evidence).map(e => e.segmentId)).toEqual(['2'])
    const prompt = calls.map(c => c.messages.at(-1)?.content).join('\n')
    expect(prompt).not.toContain('要旨1')
    expect(prompt).not.toContain('経緯と結論1')
    expect(prompt).not.toContain('previous_state')
  })

  it('provider復旧だけでは既存原文を再送しない', async () => {
    const before = fakeLlm(), after = fakeLlm()
    const store = new ContextStore()
    store.addSegment(segment('1', '復旧前の議論。', 0))
    const generator = new LiveMinutesGenerator(before.llm as never, store, limits)
    await generator.update('ja')
    generator.replaceLlm(after.llm as never)
    await generator.update('ja')
    expect(after.calls).toHaveLength(0)
    store.addSegment(segment('2', '復旧後の新しい議論。', 60_000))
    await generator.update('ja')
    expect(after.calls.flatMap(evidence).map(e => e.segmentId)).toEqual(['2'])
  })

  it('遅着翻訳と終端情報は再生成を起こさず原文だけを入力にする', async () => {
    const { calls, llm } = fakeLlm()
    const store = new ContextStore()
    const source = { ...segment('1', 'Original meeting discussion.', 0), lang: 'en' as const }
    store.addSegment(source)
    const generator = new LiveMinutesGenerator(llm as never, store)
    await generator.update('ja')
    expect(calls.flatMap(evidence)[0].text).toBe(source.text)
    calls.length = 0
    store.addSegment({ ...source, translations: { ja: '後から到着した翻訳。' }, translationOutcomes: {
      ja: { kind: 'translated', provider: 'production-adapter', textBytes: 20 }
    } })
    await generator.update('ja')
    expect(calls).toHaveLength(0)
  })

  it('原文訂正は当該chunkを作り直し、削除された話題は残さない', async () => {
    const { calls, llm } = fakeLlm()
    const store = new ContextStore()
    store.addSegment(segment('1', '訂正前の予算。', 0))
    store.addSegment(segment('2', 'そのままの技術論。', 60_000))
    const generator = new LiveMinutesGenerator(llm as never, store, limits)
    await generator.update('ja')
    calls.length = 0
    store.addSegment(segment('1', '訂正後の予算。', 0))
    await generator.update('ja')
    expect(calls.flatMap(evidence).map(e => e.segmentId)).toEqual(['1'])
    expect(calls.flatMap(evidence)[0].text).toBe('訂正後の予算。')
    store.removeSegment('1')
    const live = await generator.update('ja')
    expect(live.points.flatMap(p => p.sources?.map(source => source.segmentId))).toEqual(['2'])
  })

  it('全体更新は先頭から再生成し、出力言語変更でも再生成する', async () => {
    const { calls, llm } = fakeLlm()
    const store = new ContextStore()
    store.addSegment(segment('1', '予算を議論。', 0))
    const generator = new LiveMinutesGenerator(llm as never, store)
    await generator.update('ja')
    await generator.update('ja', 'standard', { rebuild: true })
    await generator.update('en')
    expect(calls).toHaveLength(4) // The fake still returns Japanese, so English gets one retry.
    expect(calls[2].messages[0].content).toContain('English')
  })

  it('有効なsummaryだけの項目へ原文全文を重複追記しない', async () => {
    const { llm } = fakeLlm(r => ({ sections: [{ title: '予算', synopsis: '投資を絞る。', summary: '予算が縮小したため、対象を絞る。', evidenceIds: evidence(r).map(e => e.evidenceId) }] }))
    const store = new ContextStore()
    store.addSegment(segment('1', '長く話した元の発言。', 0))
    const live = await new LiveMinutesGenerator(llm as never, store).update('ja')
    expect(live.points.map(p => p.text)).toEqual(['予算: 予算が縮小したため、対象を絞る。'])
  })

  it('存在しない根拠の作文は捨て、未要約状態と根拠を残す', async () => {
    const { llm } = fakeLlm(() => ({ sections: [{ title: '架空の採用', summary: '本番採用を決定。', evidenceIds: ['E999'] }], decisions: [{ text: '架空の決定', evidenceIds: ['E999'] }] }))
    const store = new ContextStore()
    store.addSegment(segment('1', '解析条件を次回確認する。', 0))
    const live = await new LiveMinutesGenerator(llm as never, store).update('ja')
    expect(JSON.stringify(live)).not.toContain('架空')
    expect(live.decisions).toEqual([])
    expect(live.points).toEqual([])
    expect(live.unavailableSourceCount).toBe(1)
  })

  it('長い一発言を黙って切り捨てず全fragmentを上限内で入力する', async () => {
    const { calls, llm } = fakeLlm(() => ({}))
    const store = new ContextStore()
    const text = `先頭。${'背景と条件を詳しく説明する。'.repeat(200)}末尾。`
    store.addSegment(segment('1', text, 0))
    const live = await new LiveMinutesGenerator(llm as never, store, { sourceChunkMaxChars: 900 }).update('ja', 'detailed')
    expect(calls.length).toBeGreaterThan(1)
    expect(calls.every(c => c.messages.at(-1)!.content.length <= 900)).toBe(true)
    expect(calls.flatMap(evidence).map(e => e.text).join('')).toBe(text)
    expect(live.points).toEqual([])
    expect(live.unavailableSourceCount).toBeGreaterThan(0)
  })

  it('失敗chunkを原文で残し、新着時にそこだけを再試行する', async () => {
    let fail = true
    const { calls, llm } = fakeLlm(r => {
      if (fail && evidence(r).some(e => e.segmentId === '2')) throw new Error('temporary failure')
      return answer(r)
    })
    const store = new ContextStore()
    for (let i = 1; i <= 3; i++) store.addSegment(segment(String(i), `議題${i}の原文。`, i * 60_000))
    const generator = new LiveMinutesGenerator(llm as never, store, limits)
    const failed = await generator.update('ja')
    expect(failed.unavailableSourceCount).toBe(1)
    expect(failed.points.some(p => p.text.includes('議題3:'))).toBe(true)
    fail = false
    calls.length = 0
    store.addSegment(segment('4', '最後の新しい議題。', 240_000))
    const recovered = await generator.update('ja')
    expect(calls.flatMap(evidence).map(e => e.segmentId)).toEqual(['2', '4'])
    expect(recovered.points).toHaveLength(4)
    expect(recovered.unavailableSourceCount).toBe(0)
  })
})

it('S49 never publishes a result whose original evidence was corrected while generating', async () => {
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const store = new ContextStore()
  store.addSegment(segment('original', '予算は十万円です。', 0))
  const llm = { local: true, fastModel: 'fake', qualityModel: 'fake', client: { chat: { completions: {
    create: async (request: Request) => { await gate; return { choices: [{ message: { content: JSON.stringify(answer(request)) } }] } }
  } } } }
  const generator = new LiveMinutesGenerator(llm as never, store, limits)
  const pending = generator.update('ja')
  store.addSegment(segment('original', '予算は百万円です。', 0))
  release()
  await expect(pending).rejects.toThrow('source changed')
  const latest = await generator.update('ja')
  expect(latest.points.length).toBeGreaterThan(0)
})
