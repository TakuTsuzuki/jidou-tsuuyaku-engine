import { describe, expect, it } from 'vitest'
import { boostSttLanes, boostCoreLanesReady } from '../src/shared/boostSttPolicy'

describe('S39-10/S62-1/S69-2 Boostの言語別必須lane (CORE-5)', () => {
  it('zh-Hansとhiを相手・自分で独立に選ぶ', () => {
    expect(boostSttLanes({ meetingLanguage: 'zh-Hans', myLanguage: 'hi' })).toEqual({ remoteStt: 'local', myStt: 'cloud' })
    expect(boostSttLanes({ meetingLanguage: 'hi', myLanguage: 'zh-Hans' })).toEqual({ remoteStt: 'cloud', myStt: 'local' })
    expect(boostSttLanes({ meetingLanguage: 'auto', myLanguage: 'pt' })).toEqual({ remoteStt: 'cloud', myStt: 'local' })
  })
  it('端末内レーンのcloudを要求せず、非対応レーンの縮退や未起動を受理しない', () => {
    const pair = { meetingLanguage: 'zh-Hans', myLanguage: 'hi' }
    const lanes = { remoteStt: 'local', myStt: 'cloud', translation: 'local', minutes: 'cloud' } as const
    expect(boostCoreLanesReady(lanes, pair)).toBe(true)
    expect(boostCoreLanesReady({ ...lanes, myStt: 'local' }, pair)).toBe(false)
    expect(boostCoreLanesReady({ ...lanes, remoteStt: 'unavailable' }, pair)).toBe(false)
    expect(boostCoreLanesReady({ ...lanes, translation: 'unavailable' }, pair)).toBe(false)
  })
})
