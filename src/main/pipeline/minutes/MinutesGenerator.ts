import type { Lang, MeetingBrief, TranscriptSegment } from '@shared/types'
import { LANG_LABEL } from '@shared/types'
import type { Llm } from '../llm'
import { stripThink } from '../llm'

const system = (lang: Lang): string => `あなたは議事録作成の専門家です。会議の文字起こしから${LANG_LABEL[lang]}で簡潔かつ実用的な議事録を作成してください。
以下の構成のMarkdown本文のみを出力(前置き・コードフェンス禁止、見出しは##):
## 概要
(2〜4行)
## 主な論点
(箇条書き)
## 決定事項
(箇条書き。なければ「なし」)
## アクションアイテム
(- [ ] 担当: 内容(期限) の形式。なければ「なし」)
## 未解決・次回への持ち越し
(なければこの見出しごと省略)`

/** 文字起こし全文からLLMで議事録本文(Markdown)を生成する。品質優先モデルを使用する。 */
export class MinutesGenerator {
  constructor(private llm: Llm) {}

  async generate(segments: TranscriptSegment[], brief: MeetingBrief, lang: Lang): Promise<string> {
    const transcript = segments.map((s) => `${s.speaker}: ${s.text}`).join('\n')
    const briefBlock = [
      brief.agenda && `議題: ${brief.agenda}`,
      brief.participants && `参加者: ${brief.participants}`,
      brief.myRole && `記録者の立場: ${brief.myRole}`
    ]
      .filter(Boolean)
      .join('\n')

    const res = await this.llm.client.chat.completions.create({
      model: this.llm.qualityModel,
      // S30-10: 議事録本文の上限(オンデバイスFMの暴走生成を防ぐ)
      max_completion_tokens: 1_500,
      messages: [
        { role: 'system', content: system(lang) },
        {
          role: 'user',
          content: [briefBlock && `<brief>\n${briefBlock}\n</brief>`, `<transcript>\n${transcript}\n</transcript>`]
            .filter(Boolean)
            .join('\n\n')
        }
      ]
    })
    return stripThink(res.choices[0]?.message?.content ?? '')
  }
}
