export type NoteRecordState = 'generated' | 'editing' | 'confirming' | 'confirmed' | 'linked'

export interface LinkedEvent {
  eventId: string
  title: string
  calendar: string
}

export interface NoteRecord {
  state: NoteRecordState
  revision: number
  inputHash: string
  confirmedRevision?: number
  linkedEvent?: LinkedEvent
}

export type MinutesConfirmChoice =
  | { kind: 'link'; eventId: string; title: string; calendar: string }
  | { kind: 'new' }
  | { kind: 'none' }

export interface MinutesConfirmRequest {
  stamp: string
  entitled: boolean
  title: string
  choice: MinutesConfirmChoice
  calendarId: string | null
}

export type MinutesConfirmResult =
  | { ok: true; record: NoteRecord }
  | { ok: false; reason: 'not_entitled' | 'invalid' | 'no_minutes' | 'calendar_failed'; message?: string }

export type NoteRecordEvent =
  | { type: 'generated'; inputHash: string }
  | { type: 'edit' }
  | { type: 'confirm_start' }
  | { type: 'confirm_done'; linkedEvent: LinkedEvent | null }
  | { type: 'confirm_failed' }
  | { type: 'reopen' }

export function transition(record: NoteRecord, event: NoteRecordEvent): NoteRecord {
  if (event.type === 'generated') {
    if (event.inputHash === record.inputHash) return record
    const { confirmedRevision: _confirmedRevision, ...next } = record
    return { ...next, state: 'generated', revision: record.revision + 1, inputHash: event.inputHash }
  }
  if (event.type === 'edit' && record.state === 'generated') return { ...record, state: 'editing' }
  if (event.type === 'confirm_start' && record.state === 'editing') return { ...record, state: 'confirming' }
  if (event.type === 'confirm_failed' && record.state === 'confirming') return { ...record, state: 'editing' }
  if (event.type === 'confirm_done' && record.state === 'confirming') {
    return event.linkedEvent
      ? { ...record, state: 'linked', confirmedRevision: record.revision, linkedEvent: event.linkedEvent }
      : { ...record, state: 'confirmed', confirmedRevision: record.revision, linkedEvent: undefined }
  }
  if (event.type === 'reopen' && (record.state === 'confirmed' || record.state === 'linked')) {
    return { ...record, state: 'editing' }
  }
  return record
}
