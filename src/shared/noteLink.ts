const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const NOTE_PATH = new RegExp(`^/note/(${UUID})$`, 'i')
const NOTE_URL = new RegExp(`^jido://note/(${UUID})$`, 'i')

/** S74-4: custom protocol / loopback で共用する、副作用のない受理境界。 */
export function parseNoteOpenRequest(urlOrPath: string): { meetingId: string } | null {
  const match = NOTE_URL.exec(urlOrPath) ?? NOTE_PATH.exec(urlOrPath)
  return match ? { meetingId: match[1] } : null
}
