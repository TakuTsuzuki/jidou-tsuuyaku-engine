import { describe, expect, it } from 'vitest'
import {
  MINUTES_CLOUD_BASELINE_MODEL,
  MINUTES_CLOUD_EVALUATION_ORDER,
  MINUTES_CLOUD_NORMAL_PATH_FORBIDDEN
} from '../src/shared/minutesModelPolicy'

describe('S60-4 議事録model qualification policy', () => {
  it('安価な候補から評価し、baselineはTerra、Solは通常経路で使わない', () => {
    expect(MINUTES_CLOUD_EVALUATION_ORDER).toEqual(['gpt-5.6-luna', 'gpt-5.6-terra'])
    expect(MINUTES_CLOUD_BASELINE_MODEL).toBe('gpt-5.6-terra')
    expect(MINUTES_CLOUD_NORMAL_PATH_FORBIDDEN).toContain('gpt-5.6-sol')
    expect(MINUTES_CLOUD_NORMAL_PATH_FORBIDDEN).not.toContain(MINUTES_CLOUD_BASELINE_MODEL)
  })
})
