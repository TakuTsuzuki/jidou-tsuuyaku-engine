import type { Lang, ListenLang, Suggestion } from '@shared/types'
import { LANG_LABEL } from '@shared/types'
import type { Llm } from '../llm'
import { parseJsonLoose } from '../llm'
import type { ContextStore } from '../context/ContextStore'

const system = (meetingLang: ListenLang, myLang: Lang, local: boolean): string => {
  const meeting = meetingLang === 'auto' ? '会議で使われている言語' : LANG_LABEL[meetingLang]
  const mine = LANG_LABEL[myLang]
  return `あなたは会議中のユーザー(${mine}話者、${meeting}の会議に参加中)を支援するコパイロットです。
会話の文脈から次をJSONで出力してください:
{
  "situationSummary": "議論の現状(${mine}で1–2行)",
  "anticipatedQuestion": "ユーザーが次に聞かれそうなこと(${mine}で。なければnull)",
  "replies": [{ "en": "そのまま話せる${meeting}の応答", "ja": "その${mine}対訳" }] // 3件
}${local ? '\n/no_think' : ''}`
}

/** 「次の一手」生成(docs/ARCHITECTURE.md §4)。非同期・品質優先 */
export class Suggester {
  private seq = 0

  constructor(
    private llm: Llm,
    private store: ContextStore
  ) {}

  async suggest(meetingLang: ListenLang, myLang: Lang): Promise<Suggestion> {
    const res = await this.llm.client.chat.completions.create({
      model: this.llm.qualityModel,
      ...(this.llm.local ? {} : { response_format: { type: 'json_object' as const } }),
      messages: [
        { role: 'system', content: system(meetingLang, myLang, this.llm.local) },
        { role: 'user', content: this.store.promptContext() }
      ]
    })
    const parsed = parseJsonLoose(res.choices[0]?.message?.content ?? '')
    return {
      id: `sug-${++this.seq}`,
      situationSummary: typeof parsed.situationSummary === 'string' ? parsed.situationSummary : '',
      anticipatedQuestion:
        typeof parsed.anticipatedQuestion === 'string' ? parsed.anticipatedQuestion : undefined,
      replies: Array.isArray(parsed.replies) ? (parsed.replies as Suggestion['replies']) : []
    }
  }
}
