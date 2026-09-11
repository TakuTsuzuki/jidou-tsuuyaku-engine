import { expect, it } from 'vitest'
import { observedServiceCpuDelta, summarizeUsage, unfinishedTranslations, unrenderedUpdates } from '../scripts/e2e/meeting-performance-metrics'
import type { TranscriptSegment } from '../src/shared/types'

it('rejects a silent translation backlog even when every original caption exists', () => {
  const segment: TranscriptSegment={id:'remote-8',speaker:'S?',lang:'en',text:'Public test.',isFinal:true,startMs:0,endMs:1000}
  expect(unfinishedTranslations([segment],'ja','en')).toEqual(['remote-8:ja'])
  expect(unfinishedTranslations([{...segment,translations:{ja:'公開テスト。'},translationStates:{ja:'done'},
    translationOutcomes:{ja:{kind:'translated',provider:'apple',textBytes:18}}}],'ja','en')).toEqual([])
  expect(unfinishedTranslations([{...segment,translations:{ja:'公開テスト。'},translationStates:{ja:'running'}}],'ja','en')).toEqual(['remote-8:ja'])
})

it('accepts a coalesced partial only when its immediate successor reaches display', () => {
  const events=[{id:'a',receivedAt:0,paintOpportunityAt:null},
    {id:'a',receivedAt:20,paintOpportunityAt:32}]
  expect(unrenderedUpdates(events)).toEqual([])
})

it('rejects a stalled UI even if a chain of superseding partials ends in a visible final', () => {
  const events=Array.from({length:50},(_,i)=>({id:'a',receivedAt:i*20,paintOpportunityAt:null as number|null}))
  events.push({id:'a',receivedAt:1000,paintOpportunityAt:1016})
  expect(unrenderedUpdates(events)).toHaveLength(49)
})

it('rejects an unrendered source when another source renders, or its successor arrives too late', () => {
  const events=[{id:'a',receivedAt:0,paintOpportunityAt:null},
    {id:'b',receivedAt:20,paintOpportunityAt:32},
    {id:'a',receivedAt:30,paintOpportunityAt:150}]
  expect(unrenderedUpdates(events)).toEqual([events[0]])
})

it('allows an immediate explicit withdrawal, but not a long-stalled draft removed at Stop', () => {
  const events=[{id:'a',receivedAt:0,paintOpportunityAt:null}]
  expect(unrenderedUpdates(events,[{id:'a',receivedAt:20}])).toEqual([])
  expect(unrenderedUpdates(events,[{id:'a',receivedAt:2000}])).toEqual(events)
  expect(unrenderedUpdates(events,[{id:'b',receivedAt:20}])).toEqual(events)
})

const usage = (pid: number, born: number, ownSeconds: number, exitedChildSeconds = 0) =>
  ({pid, born, ownSeconds, exitedChildSeconds, rssBytes: 100})

it('does not count a new or recycled OS process lifetime as work during the interval', () => {
  expect(observedServiceCpuDelta([usage(1, 10, 100), usage(2, 20, 100)],
    [usage(1, 10, 100.5), usage(2, 30, 400), usage(3, 40, 1000)])).toBe(0.5)
})

it('includes an exited worker exactly once and excludes intervals across phase boundaries', () => {
  const samples = [
    {stage:'speech',wallMs:0,processes:[usage(1,1,1),usage(2,2,2)],osServices:[],osServicesUnreadable:0},
    {stage:'speech',wallMs:1000,processes:[usage(1,1,1.1,2.2)],osServices:[],osServicesUnreadable:1},
    {stage:'stop',wallMs:2000,processes:[usage(1,1,8,2.2)],osServices:[],osServicesUnreadable:0}
  ]
  expect(summarizeUsage(samples)[0].familyCpuPercent).toBeCloseTo(30)
  expect(summarizeUsage(samples)[0].maxUnreadableServices).toBe(1)
  expect(summarizeUsage(samples)[1].familyCpuPercent).toBeNull()
})
