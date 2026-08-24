import { describe, expect, it, vi } from 'vitest'
import { createListeningRecoverySubscription } from '../src/main/billing/listeningRecovery'

describe('LF-20 purchase recovery listening subscription', () => {
  it('false→true遷移だけをsingle-flight購読する', async () => {
    let resolveRecovery!: () => void
    const recover = vi.fn().mockImplementation(
      () => new Promise<void>((resolve) => { resolveRecovery = resolve })
    )
    const subscription = createListeningRecoverySubscription(recover)
    subscription(false)
    subscription(true)
    subscription(true)
    expect(recover).toHaveBeenCalledTimes(1)
    resolveRecovery()
    await Promise.resolve()
    subscription(false)
    subscription(true)
    expect(recover).toHaveBeenCalledTimes(2)
  })

  it('recoveryのrejectを購読境界で局所化し、次の遷移を妨げない', async () => {
    const recover = vi.fn()
      .mockRejectedValueOnce(new Error('billing offline'))
      .mockResolvedValueOnce(undefined)
    const subscription = createListeningRecoverySubscription(recover)
    subscription(true)
    await Promise.resolve()
    await Promise.resolve()
    subscription(false)
    subscription(true)
    expect(recover).toHaveBeenCalledTimes(2)
  })
})
