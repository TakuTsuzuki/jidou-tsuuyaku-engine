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
        liveIntent: () => ({ stillOn: () => true }), resumeLive: vi.fn(async () => { calls.push('resume') })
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
      liveIntent: () => ({ stillOn: () => true }), resumeLive: vi.fn(async () => { calls.push('resume') })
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
      liveIntent: () => ({ stillOn: () => true }), resumeLive: vi.fn(async () => { calls.push('resume') })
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
        liveIntent: () => ({ stillOn: () => true }), resumeLive: resume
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
      liveIntent: () => ({ stillOn: () => true }), resumeLive: vi.fn(async () => undefined)
    })
    const first = boundary.swap(2)
    const latest = boundary.swap(3)
    release?.()
    await Promise.all([first, latest])
    expect(applied).toEqual([3])
  })
})

describe('S3(監査 2026-09-24): 言語切替の完了は、OFF・障害停止の後に同時通訳を立て直さない', () => {
  type Intent = { on: boolean; generation: number }
  const off = (intent: Intent): void => { intent.on = false; intent.generation++ }
  const liveBoundary = (intent: Intent, calls: string[]) => new SpeakLanguageSwitchBoundary({
    phaseNow: () => 'live',
    waitUntilIdle: vi.fn(async () => undefined),
    stopLiveInput: vi.fn(),
    cancelUnsentLive: vi.fn(),
    drainCommittedLive: vi.fn(async () => undefined),
    applySelection: vi.fn(async (epoch) => { calls.push(`apply:${epoch}`) }),
    // 境界で live を止めた時点の意図を控え、再開時にまだ同じ意図かを確かめる
    liveIntent: () => {
      if (!intent.on) return null
      const generation = intent.generation
      return { stillOn: () => intent.on && intent.generation === generation }
    },
    resumeLive: vi.fn(async () => { calls.push('resume') })
  })

  it('切替の途中で意図が OFF になったら、選択は適用しても live は再開しない', async () => {
    const calls: string[] = []
    const intent = { on: true, generation: 1 }
    const boundary = liveBoundary(intent, calls)
    const swapping = boundary.swap(3)
    off(intent) // 利用者の OFF、または経路喪失・入力喪失による停止
    const token = await swapping
    expect(await boundary.resume(token)).toBe(false)
    expect(calls).toEqual(['apply:3'])
  })

  it('切替の完了後・再開の前に意図が OFF になっても、live は再開しない', async () => {
    const calls: string[] = []
    const intent = { on: true, generation: 1 }
    const boundary = liveBoundary(intent, calls)
    const token = await boundary.swap(4)
    expect(token).not.toBeNull()
    off(intent)
    expect(await boundary.resume(token)).toBe(false)
    expect(calls).toEqual(['apply:4'])
  })

  it('revokeResume(clearResumeAuthorization)は、進行中の切替の再開許可も取り消す', async () => {
    const calls: string[] = []
    const intent = { on: true, generation: 1 }
    const boundary = liveBoundary(intent, calls)
    const swapping = boundary.swap(5)
    boundary.revokeResume()
    const token = await swapping
    expect(await boundary.resume(token)).toBe(false)
    expect(calls).toEqual(['apply:5'])
  })

  it('negative control: 意図が変わらなければ切替後に live を再開する', async () => {
    const calls: string[] = []
    const intent = { on: true, generation: 1 }
    const boundary = liveBoundary(intent, calls)
    const token = await boundary.swap(6)
    expect(await boundary.resume(token)).toBe(true)
    expect(calls).toEqual(['apply:6', 'resume'])
  })

  it('本番の結線: 再開は同時通訳の意図(世代つき)で守られ、clearResumeAuthorization は空関数ではない', async () => {
    const { readFileSync } = await import('node:fs')
    const source = readFileSync(new URL('../src/main/runtime/AudioRuntime.ts', import.meta.url), 'utf8')
    expect(source).not.toMatch(/clearResumeAuthorization:\s*\(\)\s*=>\s*undefined/)
    expect(source).toMatch(/clearResumeAuthorization:\s*\(\)\s*=>\s*languageSwitchBoundary\?\.revokeResume\(\)/)
    expect(source).toMatch(/liveIntent:\s*\(\)\s*=>\s*\{[^}]*simultaneousIntent\.currentToken\(\)/)
  })
})

