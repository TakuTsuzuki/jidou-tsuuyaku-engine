import { describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({
  app: { whenReady: vi.fn(async () => {}), getLocale: () => 'en-US', exit: vi.fn() },
  dialog: { showErrorBox: vi.fn() }
}))
vi.mock('electron', () => electron)
vi.mock('@edition/credentialWorker', () => ({
  isCredentialWorkerInvocation: () => false,
  runCredentialWorker: vi.fn()
}))
vi.mock('../src/main/index', () => { throw new Error('synthetic module initialization failure') })

describe('S55 startup before the main module can install its handlers', () => {
  it('reports a failed main import and exits instead of remaining alive without a window', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await import('../src/main/bootstrap')
      await vi.waitFor(() => expect(electron.app.exit).toHaveBeenCalledWith(1), { timeout: 250 })
      expect(electron.dialog.showErrorBox).toHaveBeenCalledWith(
        'Could not start the app',
        'Initialization failed. Restart the app. If the problem continues, contact support.'
      )
      expect(electron.dialog.showErrorBox.mock.calls.flat().join(' ')).not.toContain('synthetic')
      expect(log).toHaveBeenCalled()
    } finally { log.mockRestore() }
  })
})
