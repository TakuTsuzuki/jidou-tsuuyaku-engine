void import('@edition/credentialWorker').then(async (worker) => {
  if (worker.isCredentialWorkerInvocation()) {
    await worker.runCredentialWorker()
    return
  }
  await import('./index')
})
