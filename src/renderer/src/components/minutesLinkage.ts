import type { LinkedEvent } from '@shared/minutesRecord'

export type MinutesLinkage =
  | { kind: 'unconfirmed' }
  | { kind: 'confirmed' }
  | { kind: 'linked'; title: string }

export function minutesLinkage(snapshot: {
  confirmedAt: string | null
  linkedEvent: LinkedEvent | null
}): MinutesLinkage {
  if (snapshot.linkedEvent) return { kind: 'linked', title: snapshot.linkedEvent.title }
  return snapshot.confirmedAt ? { kind: 'confirmed' } : { kind: 'unconfirmed' }
}
