import { describe, expect, it } from 'vitest'
import { createEpochRegistry } from '../src/main/kernel/epoch'
import { MeetingRuntimeCoordinator } from '../src/main/runtime/MeetingRuntimeCoordinator'
import { admitSpeechUtterance } from '../src/main/speak/utteranceAdmission'

describe('S60-8 standalone speech admission', () => {
  it('works without activating a meeting and cancellation fences each independent utterance', () => {
    const runtime = new MeetingRuntimeCoordinator(createEpochRegistry())
    const first = admitSpeechUtterance(runtime, 'consecutive')
    expect(first?.canCommit()).toBe(true)
    expect(runtime.currentToken()).toBeNull()
    expect(runtime.state()).toBe('Stopped')
    first!.cancel()
    const next = admitSpeechUtterance(runtime, 'consecutive')
    expect(first!.commitStage('route', 'late-audio').ok).toBe(false)
    expect(next?.canCommit()).toBe(true)
    next!.cancel()
  })

  it('uses the active meeting scope and cannot bypass its Stop or failed cleanup', async () => {
    const runtime = new MeetingRuntimeCoordinator(createEpochRegistry())
    await runtime.start(async ({ activate }) => {
      activate({ quiesceSources: () => { throw new Error('input-stop-failed') } })
    })
    const speech = admitSpeechUtterance(runtime, 'consecutive')
    expect(speech?.canCommit()).toBe(true)
    const stopping = runtime.stop('user')
    expect(speech?.canCommit()).toBe(false)
    expect(admitSpeechUtterance(runtime, 'consecutive')).toBeNull()
    await stopping
    expect(runtime.hasPendingCleanup()).toBe(true)
    expect(admitSpeechUtterance(runtime, 'consecutive')).toBeNull()
  })
})
