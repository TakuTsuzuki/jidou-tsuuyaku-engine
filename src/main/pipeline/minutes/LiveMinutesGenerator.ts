import type { Lang, LiveMinutes } from '@shared/types'
import { LANG_LABEL } from '@shared/types'
import type { Llm } from '../llm'
import { parseJsonLoose } from '../llm'
import { normalizeLiveMinutes } from '@shared/liveMinutes'
import type { ContextStore } from '../context/ContextStore'
import { config } from '../../config'

const system = (lang: Lang): string => `あなたは会議のリアルタイム書記です。文字起こし(進行中)から「議論の現在地」を${LANG_LABEL[lang]}でJSON出力してください:
{
  "currentIssue": "いま議論している論点(1行、体言止め)",
  "overview": "会議全体の概要(ここまでの流れを2行以内)",
  "points": [{ "speaker": "S1", "text": "その話者の主張・立場の要点(1行)" }],
  "decisions": ["確定した決定事項のみ"],
  "actionItems": ["担当: 内容(期限)。担当・期限が不明なら内容のみ"],
  "openQuestions": ["未解決・保留の論点"]
}
- pointsは話者ごとに最新の立場へ統合する(発言の羅列にしない)
- 確定していないものをdecisions/actionItemsに入れない
- 前回の状態が渡されたら差分更新する(安定した表示のため不要な言い換えをしない)`

/**
 * リアルタイム議事録(docs/ARCHITECTURE.md §7)。発言確定ごとにデバウンスして
 * 「今のissue・話者ごとの要点・決定・未解決」を更新する。速度優先で翻訳と同モデルを使う。
 */
export class LiveMinutesGenerator {
  private previous: LiveMinutes | null = null

  constructor(
    private llm: Llm,
    private store: ContextStore
  ) {}

  async update(lang: Lang): Promise<LiveMinutes> {
    const res = await this.llm.client.chat.completions.create({
      model: this.llm.fastModel,
      // S30-10: 背景処理は必ず上限を切る(オンデバイスFMは無制限だと数十秒生成し続ける)
      max_completion_tokens: 600,
      ...(this.llm.local ? {} : { response_format: { type: 'json_object' as const } }),
      messages: [
        { role: 'system', content: system(lang) },
        {
          role: 'user',
          content: [
            this.previous && `<previous_state>\n${JSON.stringify(this.previous)}\n</previous_state>`,
            this.store.promptContext(config.context.promptMaxTokens)
          ]
            .filter(Boolean)
            .join('\n\n')
        }
      ]
    })
    // S30-12: 型アサーションは禁止。LLMはスキーマを守らず、実測ではactionItemsに
    // {task, deadline}オブジェクトを返してrendererのReactを落とした(画面が真っ暗)。
    // 要素ごとに検査して文字列へ落とすのはnormalizeLiveMinutesの責務
    const live = normalizeLiveMinutes(parseJsonLoose(res.choices[0]?.message?.content ?? ''))
    this.previous = live
    return live
  }
}
