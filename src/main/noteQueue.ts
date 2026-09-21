const tails = new Map<string, Promise<void>>()
const deleted = new Set<string>()

export function markNoteDeleted(stamp: string): void {
  deleted.add(stamp)
}

export function noteIsDeleted(stamp: string): boolean {
  return deleted.has(stamp)
}

export function restoreNote(stamp: string): void {
  deleted.delete(stamp)
}

export function runForNote<T>(stamp: string, fn: () => Promise<T>): Promise<T> {
  const previous = tails.get(stamp) ?? Promise.resolve()
  const current = previous.catch(() => undefined).then(fn)
  const settled = current.then(() => undefined, () => undefined)
  tails.set(stamp, settled)
  void settled.finally(() => {
    if (tails.get(stamp) === settled) tails.delete(stamp)
  })
  return current
}
