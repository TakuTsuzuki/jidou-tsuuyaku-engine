import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { COMMERCIAL_QUOTA_WIRE_FIELDS, type CommercialQuota } from '../src/main/commercial/types'

/**
 * S38-10: the engine's quota DTO must track the server OpenAPI `Quota` schema (canon:
 * server/docs/contracts/openapi.yaml). Every required wire field is either consumed by
 * the parser or explicitly listed as not-consumed; `held_sen` in particular is consumed.
 */
function quotaSchemaBlock(): string {
  const openapi = readFileSync(resolve(__dirname, '../../server/docs/contracts/openapi.yaml'), 'utf8')
  const block = openapi.match(/\n    Quota:\n([\s\S]*?)(?=\n    [A-Z][A-Za-z0-9]+:\n)/u)?.[1]
  if (!block) throw new Error('Quota schema not found')
  return block
}

function requiredFields(block: string): string[] {
  const required = block.match(/required:\n((?:\s+- [a-z_]+\n)+)/u)?.[1]
  if (!required) throw new Error('Quota.required not found')
  return [...required.matchAll(/- ([a-z_]+)/gu)].map((match) => match[1]!)
}

describe('S38-10 engine quota DTO ⇔ OpenAPI Quota schema parity', () => {
  it('held_senはserver契約でrequired・additive・nonnegativeであり、engineはそれを別fieldとして消費する', () => {
    const block = quotaSchemaBlock()
    expect(requiredFields(block)).toContain('held_sen')
    const held = block.match(/held_sen:\n([\s\S]*?)\n        [a-z_]+:/u)?.[1] ?? ''
    expect(held).toContain('minimum: 0')
    expect(held).toMatch(/Additive/u)
    expect(COMMERCIAL_QUOTA_WIRE_FIELDS.consumed.held_sen).toBe('heldSen')
  })

  it('required wire fieldはすべてconsumed/ignoredのどちらかに明示され、両方に載る/未知のfieldが無い', () => {
    const required = requiredFields(quotaSchemaBlock())
    const consumed = Object.keys(COMMERCIAL_QUOTA_WIRE_FIELDS.consumed)
    const ignored = [...COMMERCIAL_QUOTA_WIRE_FIELDS.ignored]
    for (const field of required) {
      expect(consumed.includes(field) || ignored.includes(field), `unmapped Quota field ${field}`).toBe(true)
    }
    expect(consumed.filter((field) => ignored.includes(field))).toEqual([])
    for (const field of [...consumed, ...ignored]) {
      expect(required, `engine references a field the contract no longer requires: ${field}`).toContain(field)
    }
    // Every consumed wire field lands on a typed DTO key (compile-time fixture).
    const dtoKeys: Record<keyof CommercialQuota, true> = {
      entitledNow: true, blocked: true, balanceJpy: true, remainingSen: true, heldSen: true,
      estimatedSecondsByMode: true, warnLevelByMode: true, warnLevel: true, computedAt: true, expiryFacts: true
    }
    for (const key of Object.values(COMMERCIAL_QUOTA_WIRE_FIELDS.consumed)) {
      expect(dtoKeys[key]).toBe(true)
    }
  })
})
