/**
 * S29-1(v2): 処理系のユーザー向け表示区分(純関数)。
 *
 * モデル名・ランタイム名(Apple FM / GPT等)はUIに出さない。区分は
 * 「端末内(通常・準備後はオフライン可)」か「クラウド(高性能・利用枠を消費)」の二択。
 * 契約の込み枠とプリペイドがあるため、local=無料 / cloud=有料とは断定しない。
 * v2 2026-08-11: 旧「セキュア/ハイクオリティ」表記を廃止(「クラウド=非セキュア」という
 * 誤った対比を含意するため。ユーザー指摘)。
 *
 * 判定は**設定値ではなく実際に使われているプロバイダ**(Llm.local)で行う。
 * クラウド設定でもAPIキー無効時はローカルへ縮退するため、設定値で表示すると実態とずれる。
 */
export type LlmTier = 'local' | 'cloud' | 'none'

export interface LlmTierLabel {
  /** ヘッダーバッジ(短い) */
  badge: string
  /** 設定・診断の見出し */
  title: string
  /** 選択理由の一行説明 */
  note: string
}

export const LLM_TIER_LABEL: Record<LlmTier, LlmTierLabel> = {
  local: {
    badge: '💻 ローカル',
    title: 'ローカル',
    note: '端末内処理・準備後はオフライン可'
  },
  cloud: {
    badge: '☁️ クラウド(ハイパフォーマンス)',
    title: 'クラウド(ハイパフォーマンス)',
    note: '高性能なクラウド処理・契約またはプリペイドの利用枠を消費'
  },
  none: {
    badge: '⚠️ 翻訳エンジン未設定',
    title: '未設定',
    note: '⚙でAPIキーを設定するか、ローカルへ切り替えてください'
  }
}

/** 実際に使われているプロバイダから表示区分を決める。 */
export function llmTier(local: boolean | undefined | null): LlmTier {
  if (local === undefined || local === null) return 'none'
  return local ? 'local' : 'cloud'
}
