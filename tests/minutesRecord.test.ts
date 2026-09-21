import { describe, expect, it } from 'vitest'
import { transition, type NoteRecord } from '../src/shared/minutesRecord'

const generated = (inputHash = 'hash-1'): NoteRecord => ({
  state: 'generated', revision: 1, inputHash
})

describe('S74-1 NoteRecord 状態機械', () => {
  it('確定成功の2経路と再編集を遷移する', () => {
    const editing = transition(generated(), { type: 'edit' })
    const confirming = transition(editing, { type: 'confirm_start' })
    const confirmed = transition(confirming, { type: 'confirm_done', linkedEvent: null })
    expect(confirmed).toMatchObject({ state: 'confirmed', confirmedRevision: 1 })
    expect(transition(confirmed, { type: 'reopen' })).toMatchObject({ state: 'editing' })

    const linkedEvent = { eventId: 'event-1', title: '協業会議', calendar: '仕事' }
    const linked = transition(confirming, { type: 'confirm_done', linkedEvent })
    expect(linked).toEqual({
      state: 'linked', revision: 1, inputHash: 'hash-1', confirmedRevision: 1, linkedEvent
    })
    expect(transition(linked, { type: 'reopen' })).toMatchObject({ state: 'editing' })
  })

  it('確定失敗は editing へ戻し、不正遷移は同じ record を返す', () => {
    const record = transition(transition(generated(), { type: 'edit' }), { type: 'confirm_start' })
    expect(transition(record, { type: 'confirm_failed' })).toMatchObject({ state: 'editing' })

    const invalid = generated()
    expect(transition(invalid, { type: 'confirm_done', linkedEvent: null })).toBe(invalid)
    expect(transition(invalid, { type: 'reopen' })).toBe(invalid)
  })

  it('生成入力が同じなら revision を進めず、変われば1つ進める', () => {
    const record = generated()
    expect(transition(record, { type: 'generated', inputHash: 'hash-1' })).toBe(record)
    expect(transition(record, { type: 'generated', inputHash: 'hash-2' })).toEqual({
      state: 'generated', revision: 2, inputHash: 'hash-2'
    })
  })
})
