void import('@edition/credentialWorker').then(async (worker) => {
  if (worker.isCredentialWorkerInvocation()) {
    await worker.runCredentialWorker()
    return
  }
  await import('./index').catch(async error => {
    try {
      const { reportStartupFailure } = await import('./startupFailure')
      await reportStartupFailure(error)
    } catch {
      console.error('[startup] application module could not be loaded', error)
      process.exit(1)
    }
  })
})
