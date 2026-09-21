export interface StructuredMinutesEntry {
  text: string
  speaker: string
  speakerInferred: boolean
  evidenceIds: string[]
}

export interface StructuredMinutesAction extends StructuredMinutesEntry {
  owner: string
  ownerInferred: boolean
  deadline: string
  deadlineInferred: boolean
}

export interface StructuredMinutesSection {
  unavailable?: boolean
  lastSourceStartMs?: number
  title: string
  synopses: string[]
  summaries: string[]
  evidenceIds: string[]
  details: StructuredMinutesEntry[]
}

export interface StructuredMinutesParticipant {
  name: string
  organization: string
  role: string
  evidenceIds: string[]
}

export interface StructuredMinutes {
  sections: StructuredMinutesSection[]
  actions: StructuredMinutesAction[]
  decisions: StructuredMinutesEntry[]
  questions: StructuredMinutesEntry[]
  participants: StructuredMinutesParticipant[]
  evidenceIds: string[]
  incompleteEvidenceIds?: string[]
}
