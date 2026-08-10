/**
 * S29-1: 処理系の「ユーザーが選ぶ理由」を名前にした表示層(純関数)。
 *
 * モデル名・ランタイム名(Qwen3-4B / llama.cpp 等)はUIに出さない。ユーザーの判断軸は
 * 「無料で情報を外に出さない」か「有料で最高精度」かの二択であり、内部実装ではない。
 * 技術詳細はセットアップ画面の診断セクションにのみ残す。
 *
 * 判定は**設定値ではなく実際に使われているプロバイダ**(Llm.local)で行う。
 * クラウド設定でもAPIキー無効時はローカルへ縮退するため、設定値で表示すると
 * 「セキュア」の約束が実態とずれる(逆にクラウド送信中にセキュア表示は絶対に出さない)。
 */
export type LlmTier = 'secure' | 'quality' | 'none'

export interface LlmTierLabel {
  /** ヘッダーバッジ(短い) */
  badge: string
  /** 設定・診断の見出し */
  title: string
  /** 選択理由の一行説明 */
  note: string
}

export const LLM_TIER_LABEL: Record<LlmTier, LlmTierLabel> = {
  secure: {
    badge: '🔒 セキュア(ローカル)',
    title: 'セキュア(ローカル)',
    note: '無料・情報を端末外に出さない'
  },
  quality: {
    badge: '☁️ ハイクオリティ(クラウド)',
    title: 'ハイクオリティ(クラウド)',
    note: '有料・最高精度'
  },
  none: {
    badge: '⚠️ 翻訳エンジン未設定',
    title: '未設定',
    note: '⚙でAPIキーを設定するか、セキュア(ローカル)へ切り替えてください'
  }
}

/** 実際に使われているプロバイダから表示区分を決める。 */
export function llmTier(local: boolean | undefined | null): LlmTier {
  if (local === undefined || local === null) return 'none'
  return local ? 'secure' : 'quality'
}
