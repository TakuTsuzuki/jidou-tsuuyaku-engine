import type { CalendarAttendee, Counterpart } from './counterparts'
import type { MeetingBrief } from './types'

export interface MeetingContextCandidate {
  title: string
  attendees: CalendarAttendee[]
}

const key = (value: string): string => value.trim().toLocaleLowerCase()

/** S74-0: 永続設定を変更せず、現在の会議にだけ候補文脈を重ねる。 */
export function composeMeetingContext(
  userBrief: MeetingBrief,
  candidate: MeetingContextCandidate | null,
  counterpart: Counterpart | null
): MeetingBrief {
  const participantTokens = userBrief.participants.split(/[,\n、;/]/).map(key).filter(Boolean)
  const seenParticipants = new Set(participantTokens)
  const appendedNames: string[] = []
  for (const attendee of candidate?.attendees ?? []) {
    const name = attendee.name?.trim() ?? ''
    if (!name || seenParticipants.has(key(name))) continue
    seenParticipants.add(key(name))
    appendedNames.push(name)
  }

  const userTerms = new Set(userBrief.glossary.map((entry) => key(entry.term)))
  const counterpartTerms = (counterpart?.glossary ?? [])
    .filter((entry) => !userTerms.has(key(entry.term)))
    .map((entry) => ({ ...entry }))
  const participants = [userBrief.participants.trim(), ...appendedNames].filter(Boolean).join(', ')

  return {
    agenda: userBrief.agenda.trim() || candidate?.title.trim() || '',
    participants,
    myRole: userBrief.myRole.trim() || counterpart?.briefDefaults.myRole?.trim() || '',
    glossary: [...userBrief.glossary.map((entry) => ({ ...entry })), ...counterpartTerms]
  }
}
