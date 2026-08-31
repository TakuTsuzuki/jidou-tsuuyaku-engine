void import('@edition/credentialWorker').then(async (worker) => {
  if (worker.isCommercialCredentialWorkerInvocation()) {
    await worker.runCredentialWorker()
    return
  }
  await import('./index')
})
