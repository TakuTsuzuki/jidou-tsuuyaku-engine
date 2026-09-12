import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { RELAY_DEGRADED_REASONS } from '../src/main/commercial/relay/protocol'
import { LLM_USAGE_TOKEN_PATH } from '../src/main/commercial/llmUsageToken'

/**
 * S67-4: the engine transcribes kakigori-server contracts by hand (`relay/protocol.ts`,
 * `managedLlm.ts`). This file reads the server yaml directly so a contract change the engine
 * has not absorbed fails here instead of in production (2026-09-12 boundary audit B-1/B-3).
 * Canon: server/docs/contracts/*.yaml; root docs/audits/ENGINE-SERVER-BOUNDARY-AUDIT-2026-09-12.md.
 */
const contracts = resolve(__dirname, '../../server/docs/contracts')
const contract = (name: string): string => readFileSync(resolve(contracts, name), 'utf8')
const engineSource = (name: string): string =>
  readFileSync(resolve(__dirname, '../src/main/commercial', name), 'utf8')

describe('S67-4 server契約 ⇔ engine検証器の機械照合', () => {
  it('AsyncAPI DegradedPayload.reason enum と RELAY_DEGRADED_REASONS は集合として等しい', () => {
    const block = contract('asyncapi.yaml')
      .match(/\n    DegradedPayload:\n([\s\S]*?)(?=\n    [A-Z][A-Za-z0-9]+:\n)/u)?.[1]
    const enumList = block?.match(/reason:\n\s+type: string\n\s+enum: \[([^\]]+)\]/u)?.[1]
    expect(enumList, 'DegradedPayload.reason enum not found').toBeTruthy()
    const wire = enumList!.split(',').map((value) => value.trim()).sort()
    expect([...RELAY_DEGRADED_REASONS].sort()).toEqual(wire)
  })

  it('engineが呼ぶ /llm/v1 のpathは openapi-llm.yaml に存在する(capabilities 404の再発防止)', () => {
    const paths = [...contract('openapi-llm.yaml').matchAll(/^  (\/[^\s:]+):\s*$/gmu)].map((match) => match[1]!)
    expect(paths).toContain('/chat/completions')
    const source = ['managedLlm.ts', 'auth.ts'].map(engineSource).join('\n')
    const called = [...source.matchAll(/\/llm\/v1(\/[A-Za-z0-9_./-]+)/gu)].map((match) => match[1]!)
    for (const path of called) expect(paths, `engine calls ${path}`).toContain(path)
  })

  it('LLM usage token の発行口は engine の仮定。server契約に現れたら形状を照合し仮定を外す', () => {
    const openapi = contract('openapi.yaml')
    const published = openapi.includes(`\n  ${LLM_USAGE_TOKEN_PATH}:`)
    if (!published) {
      // Assumption stands (server-side not implemented). Keep the engine decoder's expectations visible.
      expect(LLM_USAGE_TOKEN_PATH).toMatch(/^\/api\//u)
      return
    }
    // The seam is published: the Commercial `LlmUsageToken` schema must carry exactly the 4 fields the parser reads.
    const block = openapi.match(/\n    LlmUsageToken:\n([\s\S]*?)(?=\n    [A-Z][A-Za-z0-9]+:\n)/u)?.[1]
    expect(block, 'LlmUsageToken schema').toBeTruthy()
    for (const field of ['token', 'token_type', 'usage_scope', 'expires_at']) {
      expect(block, `LlmUsageToken.${field}`).toContain(field)
    }
    expect(contract('openapi-llm.yaml')).toMatch(/cut_/u)
  })

  it('engine が知る CommercialErrorCode は server Error.code enum の部分集合。402 は supplier_paused を含む(a87ffea4)', () => {
    const openapi = contract('openapi.yaml')
    const map402 = openapi.match(/'402': \[([^\]]+)\]/u)?.[1] ?? ''
    expect(map402.split(',').map((v) => v.trim())).toContain('supplier_paused')
    const enumBlock = openapi.match(/\n    Error:\n[\s\S]*?code:\n\s+type: string\n[\s\S]*?enum:\n((?:\s+- [a-z_]+\n)+)/u)?.[1]
    expect(enumBlock, 'Error.code enum').toBeTruthy()
    const serverCodes = new Set(enumBlock!.match(/- ([a-z_]+)/gu)!.map((v) => v.slice(2)))
    for (const code of ['insufficient_balance', 'supplier_paused', 'consent_required', 'not_entitled', 'stale_token']) {
      expect(serverCodes.has(code), code).toBe(true)
    }
  })

  it('S68: Me.feature_entitlements / customer_set が契約に現れたら engine の parser が読む形か照合する(現れるまでは仮定)', () => {
    const openapi = contract('openapi.yaml')
    if (openapi.includes('feature_entitlements')) {
      expect(openapi).toContain('feature_code')
      expect(openapi).toContain('source_kind')
    }
    if (openapi.includes('customer_set')) {
      // R-46: price_term type on the product revision; the chosen amount is contract-side.
      expect(openapi).toContain('price_term')
    }
  })
})
