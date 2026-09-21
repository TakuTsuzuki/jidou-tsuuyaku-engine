import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveCounterpart, type CounterpartLedger } from '../src/shared/counterparts'
import { loadCounterpartLedger, saveCounterpartLedger } from '../src/main/counterpartStore'

const ledger: CounterpartLedger = {
  counterparts: [
    {
      id: 'acme', name: 'Acme', domains: ['acme.example'],
      people: [{ name: 'Alice', email: 'alice@acme.example' }], glossary: [], briefDefaults: {}
    },
    {
      id: 'beta', name: 'Beta', domains: ['beta.example'],
      people: [{ name: 'Bob', email: 'bob@else.example' }], glossary: [], briefDefaults: {}
    }
  ]
}

describe('S74-0 resolveCounterpart', () => {
  it('ドメイン完全一致を人名一致より優先する', () => {
    expect(resolveCounterpart([
      { name: 'Bob', email: 'guest@acme.example', isCurrentUser: false }
    ], ledger)).toEqual({ counterpart: ledger.counterparts[0], matchedBy: 'domain' })
  })

  it('ドメイン一致がなければ人名/メールの最多票を使う', () => {
    expect(resolveCounterpart([
      { name: 'Bob', email: 'visitor@unknown.example' },
      { name: '不明', email: 'bob@else.example' }
    ], ledger)).toEqual({ counterpart: ledger.counterparts[1], matchedBy: 'person' })
  })

  it('自分と自分のドメインは除外し、未知は null を返す', () => {
    expect(resolveCounterpart([
      { name: 'Me', email: 'me@acme.example', isCurrentUser: true },
      { name: 'Alice', email: 'alice@acme.example' }
    ], ledger)).toEqual({ counterpart: null, matchedBy: null })
    expect(resolveCounterpart([{ name: 'Nobody', email: 'nobody@unknown.example' }], ledger))
      .toEqual({ counterpart: null, matchedBy: null })
  })

  it('複数一致は最多票の関係先を選ぶ', () => {
    expect(resolveCounterpart([
      { email: 'one@beta.example' },
      { email: 'two@acme.example' },
      { email: 'three@acme.example' }
    ], ledger).counterpart?.id).toBe('acme')
  })
})

describe('S74-0 counterpartStore', () => {
  it('counterparts.json を tmp+rename で往復する', () => {
    const dir = mkdtempSync(join(tmpdir(), 'counterparts-'))
    saveCounterpartLedger(dir, ledger)
    expect(loadCounterpartLedger(dir)).toEqual(ledger)
    expect(JSON.parse(readFileSync(join(dir, 'counterparts.json'), 'utf8'))).toEqual(ledger)
  })

  it('破損した台帳は空台帳と警告 1 行に縮退する', () => {
    const dir = mkdtempSync(join(tmpdir(), 'counterparts-broken-'))
    writeFileSync(join(dir, 'counterparts.json'), '{broken', 'utf8')
    const warnings: string[] = []
    expect(loadCounterpartLedger(dir, (message) => warnings.push(message))).toEqual({ counterparts: [] })
    expect(warnings).toHaveLength(1)
  })
})
