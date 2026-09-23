import { describe, expect, it, vi } from 'vitest'
import type { TranscriptSegment } from '@shared/types'
import { buildMeetingTopicPrompt, parseMeetingTopicVerdict } from '@shared/meetingTopic'
import { MeetingIdleController } from '../src/main/runtime/MeetingIdleController'
import { MeetingTopicWatch } from '../src/main/runtime/MeetingTopicWatch'

const MIN = 60_000
const check = { windowMs: 10 * MIN, minChars: 20, maxSectionChars: 400 }
const seg = (id: number, atMin: number, text: string, isFinal = true): TranscriptSegment =>
  ({ id: `s${id}`, speaker: 'S1', lang: 'ja', text, isFinal, startMs: atMin * MIN })

const meeting = (): TranscriptSegment[] => [
  seg(1, 0, '今日は来期の予算配分について決めます。'),
  seg(2, 5, 'マーケティング費を一割削る案で合意しました。'),
  seg(3, 12, '次の議題は採用計画です。二名増員の件。'),
  seg(4, 25, 'ところで週末どこ行くの？キャンプいいよね。'),
  seg(5, 26, 'まだ確定していない途中の文', false)
]

describe('S60-10 end-of-meeting prompt', () => {
  it('judges the latest window against the rest of the meeting, using final text only', () => {
    const prompt = buildMeetingTopicPrompt(meeting(), check)!
    const [before, latest] = prompt.user.split('[Latest part]')
    expect(before).toContain('予算配分')
    expect(before).toContain('採用計画')
    expect(latest).toContain('キャンプ')
    expect(latest).not.toContain('予算配分')
    expect(prompt.user).not.toContain('途中の文')
    expect(prompt.system).toMatch(/Reply with exactly one word: MEETING or OTHER/)
  })

  it('skips when either side has too little speech to judge', () => {
    expect(buildMeetingTopicPrompt([], check)).toBeNull()
    expect(buildMeetingTopicPrompt([seg(1, 0, '短い'), seg(2, 15, '今日は来期の予算配分について決めます。')], check)).toBeNull()
    expect(buildMeetingTopicPrompt([seg(1, 0, '今日は来期の予算配分について決めます。'), seg(2, 15, 'はい')], check)).toBeNull()
  })

  it('keeps every section under its cap so the on-device prompt limit holds', () => {
    const long = Array.from({ length: 200 }, (_, i) => seg(i, i * 0.2, `発言${i} `.repeat(10)))
    const prompt = buildMeetingTopicPrompt(long, check)!
    expect(prompt.user.length).toBeLessThan(check.maxSectionChars * 2 + 200)
    expect(prompt.user).toContain('発言0 ')
    expect(prompt.user).toContain('発言199 ')
  })

  it('only an unambiguous OTHER counts; anything else keeps the meeting running', () => {
    expect(parseMeetingTopicVerdict('OTHER')).toBe('ended')
    expect(parseMeetingTopicVerdict(' other.\n')).toBe('ended')
    expect(parseMeetingTopicVerdict('MEETING')).toBe('continuing')
    expect(parseMeetingTopicVerdict('MEETING or OTHER')).toBe('continuing')
    expect(parseMeetingTopicVerdict('ENDED')).toBe('continuing')
    expect(parseMeetingTopicVerdict('I cannot tell')).toBe('continuing')
    expect(parseMeetingTopicVerdict('')).toBe('continuing')
  })
})

const setup = (answer: string | null = 'OTHER') => {
  let now = 0
  let listening = true
  const stop = vi.fn(async () => { listening = false })
  const onStopped = vi.fn()
  const idle = new MeetingIdleController({ quietMs: 5 * MIN, warningMs: 3 * MIN,
    now: () => now, listening: () => listening, busy: () => false, stop, onStopped,
    onContinued: () => watch.restartInterval() })
  const judge = vi.fn(async () => answer)
  const watch: MeetingTopicWatch = new MeetingTopicWatch({ intervalMs: 10 * MIN, check,
    now: () => now, listening: () => listening, canSuggest: () => idle.canSuggestEnd(),
    segments: meeting, judge, suggest: () => { idle.suggestEnd() } })
  const tick = (): void => { idle.tick(); watch.tick() }
  const speak = (): void => idle.observeInputLevel(1_000)
  return { idle, watch, judge, stop, onStopped, tick, speak,
    at: (value: number) => { now = value }, listen: (value: boolean) => { listening = value } }
}

describe('S60-10 main-owned 10 minute check', () => {
  it('asks only after each full interval of listening and warns on OTHER', async () => {
    const t = setup()
    t.tick()
    t.at(10 * MIN - 1); t.speak(); t.tick()
    expect(t.judge).not.toHaveBeenCalled()
    t.at(10 * MIN); t.speak(); t.tick()
    expect(t.judge).toHaveBeenCalledOnce()
    await vi.waitFor(() => expect(t.idle.snapshot()).toMatchObject({ kind: 'warning', reason: 'topic' }))
  })

  it('ongoing speech does not cancel the suggestion; no response ends the meeting', async () => {
    const t = setup()
    t.tick(); t.at(10 * MIN); t.speak(); t.tick()
    await vi.waitFor(() => expect(t.idle.snapshot()?.kind).toBe('warning'))
    t.at(12 * MIN); t.speak(); t.tick()
    expect(t.idle.snapshot()).toMatchObject({ kind: 'warning', reason: 'topic' })
    t.at(13 * MIN); t.speak(); t.tick()
    expect(t.stop).toHaveBeenCalledOnce()
    await vi.waitFor(() => expect(t.onStopped).toHaveBeenCalledWith('topic'))
  })

  it('continue restarts the interval instead of asking again at once', async () => {
    const t = setup()
    t.tick(); t.at(10 * MIN); t.speak(); t.tick()
    await vi.waitFor(() => expect(t.idle.snapshot()?.kind).toBe('warning'))
    const id = t.idle.snapshot()!.id
    t.at(11 * MIN); await t.idle.respond({ id, action: 'continue' })
    t.at(20 * MIN); t.speak(); t.tick()
    expect(t.judge).toHaveBeenCalledOnce()
    t.at(21 * MIN); t.speak(); t.tick()
    expect(t.judge).toHaveBeenCalledTimes(2)
  })

  it('MEETING, an unavailable model, or a failed call changes nothing', async () => {
    for (const answer of ['MEETING', null]) {
      const t = setup(answer)
      t.tick(); t.at(10 * MIN); t.speak(); t.tick()
      await vi.waitFor(() => expect(t.judge).toHaveBeenCalledOnce())
      await Promise.resolve()
      expect(t.idle.snapshot()).toBeNull()
    }
    const t = setup()
    t.judge.mockRejectedValueOnce(new Error('fm failed'))
    t.tick(); t.at(10 * MIN); t.speak(); t.tick()
    await vi.waitFor(() => expect(t.judge).toHaveBeenCalledOnce())
    await Promise.resolve()
    expect(t.idle.snapshot()).toBeNull()
  })

  it('a verdict that arrives after the meeting stopped is discarded', async () => {
    const t = setup()
    let answer!: (value: string) => void
    t.judge.mockImplementationOnce(() => new Promise(done => { answer = done }))
    t.tick(); t.at(10 * MIN); t.speak(); t.tick()
    t.listen(false); t.tick()
    t.listen(true); t.tick()
    answer('OTHER')
    await Promise.resolve(); await Promise.resolve()
    expect(t.idle.snapshot()).toBeNull()
  })

  it('never replaces a quiet warning that is already counting down', async () => {
    const t = setup()
    t.tick(); t.at(10 * MIN); t.tick()
    expect(t.idle.snapshot()).toMatchObject({ reason: 'quiet' })
    expect(t.judge).not.toHaveBeenCalled()
  })
})
