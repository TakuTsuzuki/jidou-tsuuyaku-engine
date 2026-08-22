export function createListeningRecoverySubscription(
  recover: () => Promise<void>
): (listening: boolean) => void {
  let previous = false
  let flight: Promise<void> | null = null
  return (listening) => {
    const transitioned = !previous && listening
    previous = listening
    if (!transitioned || flight) return
    const current = recover()
    flight = current
    void current.then(
      () => { if (flight === current) flight = null },
      () => { if (flight === current) flight = null }
    )
  }
}
