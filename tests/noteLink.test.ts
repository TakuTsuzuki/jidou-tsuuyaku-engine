import { describe, expect, it } from 'vitest'
import { parseNoteOpenRequest } from '../src/shared/noteLink'

const ID = '123e4567-e89b-12d3-a456-426614174000'

describe('S74-4 deep link の UUID 境界(parseNoteOpenRequest)', () => {
  it('jido URL と loopback 用 path だけを受理する', () => {
    expect(parseNoteOpenRequest(`jido://note/${ID}`)).toEqual({ meetingId: ID })
    expect(parseNoteOpenRequest(`/note/${ID}`)).toEqual({ meetingId: ID })
  })

  it('UUID の16進数は大文字も受理し、scheme/host は URL の規則どおり大文字小文字を問わない', () => {
    const upper = ID.toUpperCase()
    expect(parseNoteOpenRequest(`JIDO://NOTE/${upper}`)).toEqual({ meetingId: upper })
  })

  it.each([
    'jido://note/not-a-uuid',
    'jido://other/123e4567-e89b-12d3-a456-426614174000',
    'jido://note/123e4567-e89b-12d3-a456-426614174000/extra',
    '/other/123e4567-e89b-12d3-a456-426614174000',
    '/note/../123e4567-e89b-12d3-a456-426614174000',
    '/note/%2e%2e%2f123e4567-e89b-12d3-a456-426614174000',
    `/note/${ID}?x=1`
  ])('不正・パストラバーサル・ note 以外を拒否する: %s', (value) => {
    expect(parseNoteOpenRequest(value)).toBeNull()
  })
})
