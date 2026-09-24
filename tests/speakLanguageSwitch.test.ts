import { describe, expect, it, vi } from 'vitest'
import { SpeakLanguageSwitchBoundary } from '../src/main/speak/languageSwitch'

describe('S11-3/S11-7 Speak language phrase boundary', () => {
  it.each(['idle', 'recording', 'translating', 'speaking'] as const)(
    'applies a selection at the safe %s boundary without mixing targets',
    async (phase) => {
      const calls: string[] = []
      let release: (() => void) | undefined
      const boundary = new SpeakLanguageSwitchBoundary({
        phaseNow: () => phase,
        waitUntilIdle: () => phase === 'idle' ? Promise.resolve() : new Promise<void>((resolve) => { release = resolve }),
        stopLiveInput: vi.fn(),
        cancelUnsentLive: vi.fn(),
        drainCommittedLive: vi.fn(async () => undefined),
        applySelection: vi.fn(async (epoch) => { calls.push(`apply:${epoch}`) }),
        resumeLive: vi.fn(async () => { calls.push('resume') })
      })
      const swapping = boundary.swap(2)
      expect(calls).toEqual([])
      release?.()
      await swapping
      expect(calls).toEqual(['apply:2'])
    }
  )

  it('live cancels only unsent output, drains committed phrase, and resumes only with a current controlled token', async () => {
    const calls: string[] = []
    const boundary = new SpeakLanguageSwitchBoundary({
      phaseNow: () => 'live',
      waitUntilIdle: vi.fn(async () => undefined),
      stopLiveInput: vi.fn(() => calls.push('stop-input')),
      cancelUnsentLive: vi.fn(() => calls.push('cancel-unsent')),
      drainCommittedLive: vi.fn(async () => { calls.push('drain') }),
      applySelection: vi.fn(async (epoch) => { calls.push(`apply:${epoch}`) }),
      resumeLive: vi.fn(async () => { calls.push('resume') })
    })
    const token = await boundary.swap(4)
    expect(calls).toEqual(['stop-input', 'cancel-unsent', 'drain', 'apply:4'])
    expect(await boundary.resume(token)).toBe(true)
    expect(calls.at(-1)).toBe('resume')
    expect(await boundary.resume(token)).toBe(false)
  })

  it('deactivates live translation at a phrase boundary without applying or resuming a selection', async () => {
    const calls: string[] = []
    const boundary = new SpeakLanguageSwitchBoundary({
      phaseNow: () => 'live',
      waitUntilIdle: vi.fn(async () => undefined),
      stopLiveInput: vi.fn(() => calls.push('stop-input')),
      cancelUnsentLive: vi.fn(() => calls.push('cancel-unsent')),
      drainCommittedLive: vi.fn(async () => { calls.push('drain') }),
      applySelection: vi.fn(async (epoch) => { calls.push(`apply:${epoch}`) }),
      resumeLive: vi.fn(async () => { calls.push('resume') })
    })

    await boundary.deactivate()

    expect(calls).toEqual(['stop-input', 'cancel-unsent', 'drain'])
  })

  it.each(['quota_exhausted', 'connection_failed', 'cloud_terminal'] as const)(
    'degraded %s invalidates controlled live resume permanently',
    async (reason) => {
      const resume = vi.fn(async () => undefined)
      const boundary = new SpeakLanguageSwitchBoundary({
        phaseNow: () => 'live',
        waitUntilIdle: vi.fn(async () => undefined),
        stopLiveInput: vi.fn(),
        cancelUnsentLive: vi.fn(),
        drainCommittedLive: vi.fn(async () => undefined),
        applySelection: vi.fn(async () => undefined),
        resumeLive: resume
      })
      const token = await boundary.swap(7)
      boundary.degrade(reason)
      expect(await boundary.resume(token)).toBe(false)
      expect(resume).not.toHaveBeenCalled()
    }
  )

  it('rapid swaps invalidate the older token and apply only the latest epoch after a shared boundary', async () => {
    let release: (() => void) | undefined
    const applied: number[] = []
    const boundary = new SpeakLanguageSwitchBoundary({
      phaseNow: () => 'recording',
      waitUntilIdle: () => new Promise<void>((resolve) => { release = resolve }),
      stopLiveInput: vi.fn(),
      cancelUnsentLive: vi.fn(),
      drainCommittedLive: vi.fn(async () => undefined),
      applySelection: vi.fn(async (epoch) => { applied.push(epoch) }),
      resumeLive: vi.fn(async () => undefined)
    })
    const first = boundary.swap(2)
    const latest = boundary.swap(3)
    release?.()
    await Promise.all([first, latest])
    expect(applied).toEqual([3])
  })
})
