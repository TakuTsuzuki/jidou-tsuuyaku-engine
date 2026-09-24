import { describe, expect, it } from 'vitest'
import {
  MINUTES_CLOUD_BASELINE_MODEL,
  MINUTES_CLOUD_EVALUATION_ORDER,
  MINUTES_CLOUD_NORMAL_PATH_FORBIDDEN
} from '../src/shared/minutesModelPolicy'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { config } from '../src/main/config'

describe('S60-4 議事録model qualification policy', () => {
  it('安価な候補から評価し、baselineはTerra、Solは通常経路で使わない', () => {
    expect(MINUTES_CLOUD_EVALUATION_ORDER).toEqual(['gpt-5.6-luna', 'gpt-5.6-terra'])
    expect(MINUTES_CLOUD_BASELINE_MODEL).toBe('gpt-5.6-terra')
    expect(MINUTES_CLOUD_NORMAL_PATH_FORBIDDEN).toContain('gpt-5.6-sol')
    expect(MINUTES_CLOUD_NORMAL_PATH_FORBIDDEN).not.toContain(MINUTES_CLOUD_BASELINE_MODEL)
  })
})

describe('D-6/CORE-1: 議事録の cloud model は Personal と Commercial で同じ1つの値(料金policyの baseline)', () => {
  it('config の品質モデルは baseline で、通常経路の禁止 model を使わない', () => {
    expect(config.llm.qualityModel).toBe(MINUTES_CLOUD_BASELINE_MODEL)
    expect(MINUTES_CLOUD_NORMAL_PATH_FORBIDDEN as readonly string[]).not.toContain(config.llm.qualityModel)
  })

  it('root の料金policy(owner裁定)と同じ値を持つ', () => {
    const policy = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../docs/business/pricing-policy.json'), 'utf8')) as {
      pricing?: unknown
    }
    const text = JSON.stringify(policy)
    const qualification = text.match(/"modelQualification":\{[^}]*"initialBaseline":"([^"]+)"[^}]*"normalPathForbidden":\[([^\]]*)\]/)
    expect(qualification?.[1]).toBe(MINUTES_CLOUD_BASELINE_MODEL)
    expect(qualification?.[2]).toContain('gpt-5.6-sol')
  })

  it('Commercial の議事録 model は翻訳 model を借りず、同じ品質モデルの設定を読む', () => {
    const managed = readFileSync(resolve(import.meta.dirname, '../src/main/commercial/managedLlm.ts'), 'utf8')
    expect(managed).toMatch(/const commercialMinutesModel = \(\): string => config\.llm\.qualityModel/)
  })
})
