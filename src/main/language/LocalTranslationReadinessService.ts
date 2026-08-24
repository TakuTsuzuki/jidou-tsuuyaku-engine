import type { ApplePairReadiness } from '../pipeline/translate/appleMt'
import type { LocalTranslationPair } from '../../shared/localTranslationReadiness'

export type { LocalTranslationPair } from '../../shared/localTranslationReadiness'

export interface LocalTranslationReadinessPorts {
  readonly probe: (
    pair: LocalTranslationPair,
    options: { readonly force: true }
  ) => Promise<ApplePairReadiness>
  readonly prepare: (pair: LocalTranslationPair) => Promise<ApplePairReadiness>
}

const keyOf = (pair: LocalTranslationPair): string => `${pair.source}\u0000${pair.target}`

/** main-owned。言語一覧を変えず、Apple local pairの端末状態だけを保持する。 */
export class LocalTranslationReadinessService {
  private readonly state = new Map<string, ApplePairReadiness>()

  constructor(private readonly ports: LocalTranslationReadinessPorts) {}

  peek(pair: LocalTranslationPair): ApplePairReadiness {
    return this.state.get(keyOf(pair)) ?? 'unknown'
  }

  async refreshForSettings(pair: LocalTranslationPair): Promise<ApplePairReadiness> {
    return this.refresh(pair)
  }

  async recheckBeforeFeatureStart(pair: LocalTranslationPair): Promise<ApplePairReadiness> {
    return this.refresh(pair)
  }

  async prepare(pair: LocalTranslationPair): Promise<ApplePairReadiness> {
    const readiness = await this.ports.prepare(pair).catch(() => 'unknown' as const)
    return this.publish(pair, readiness)
  }

  private async refresh(pair: LocalTranslationPair): Promise<ApplePairReadiness> {
    const readiness = await this.ports.probe(pair, { force: true }).catch(() => 'unknown' as const)
    return this.publish(pair, readiness)
  }

  /**
   * Appleの一時的な無応答で、既に「導入可能」と確認したpairを
   * 「不明」へ降格させない。installed/unsupportedの明示応答はそのまま更新する。
   */
  private publish(
    pair: LocalTranslationPair,
    observed: ApplePairReadiness
  ): ApplePairReadiness {
    const key = keyOf(pair)
    const previous = this.state.get(key)
    const next = observed === 'unknown' && previous === 'supported' ? previous : observed
    this.state.set(key, next)
    return next
  }
}
