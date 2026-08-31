export function isCommercialCredentialWorkerInvocation(): boolean {
  return false
}

export async function runCredentialWorker(): Promise<void> {
  throw new Error('commercial_credential_worker_unavailable')
}
