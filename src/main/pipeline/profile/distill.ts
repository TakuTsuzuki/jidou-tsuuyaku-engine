import type { Llm } from '../llm'
import { parseJsonLoose, stripThink } from '../llm'
import { capProfile } from './tokens'
import type { SpeakerProfile } from './types'

const MAX_PROFILE_TOKENS = 2000

const systemPrompt = (): string => `あなたは会議議事録から、次回以降の通訳に役立つ小さな話者プロファイルを抽出します。
以下のJSON形式だけを返してください:
{
  "glossary": [{ "term": "固有名詞または専門用語", "translation": "議事録中の対訳" }],
  "stylePairs": [{ "ja": "話者meの日本語発言", "en": "対応する英語表現" }],
  "topic": "この会議のトピックを表す1行要約"
}
用語集には議事録から根拠のある固有名詞・専門用語と対訳だけを入れてください。
stylePairsは話者「me」の発言だけから抽出し、ja→enのペアを最大5件にしてください。
topicは簡潔な1行にしてください。該当項目がなければ配列は空にしてください。`

interface DistilledProfile {
  glossary: SpeakerProfile['glossary']
  stylePairs: SpeakerProfile['stylePairs']
  topic: string
}

function parseDistilled(value: Record<string, unknown>): DistilledProfile | null {
  if (!Array.isArray(value.glossary) || !Array.isArray(value.stylePairs)) return null
  const topicValue =
    typeof value.topic === 'string'
      ? value.topic
      : Array.isArray(value.topics) && typeof value.topics[0] === 'string'
        ? value.topics[0]
        : Array.isArray(value.topics) && value.topics.length === 0
          ? ''
          : null
  if (topicValue === null) return null

  const glossary = value.glossary
    .filter(
      (entry): entry is { term: string; translation: string } =>
        typeof entry === 'object' &&
        entry !== null &&
        typeof (entry as Record<string, unknown>).term === 'string' &&
        typeof (entry as Record<string, unknown>).translation === 'string'
    )
    .map(({ term, translation }) => ({ term: term.trim(), translation: translation.trim() }))
    .filter(({ term, translation }) => term.length > 0 && translation.length > 0)

  const stylePairs = value.stylePairs
    .filter(
      (entry): entry is { ja: string; en: string } =>
        typeof entry === 'object' &&
        entry !== null &&
        typeof (entry as Record<string, unknown>).ja === 'string' &&
        typeof (entry as Record<string, unknown>).en === 'string'
    )
    .map(({ ja, en }) => ({ ja: ja.trim(), en: en.trim() }))
    .filter(({ ja, en }) => ja.length > 0 && en.length > 0)
    .slice(0, 5)

  return { glossary, stylePairs, topic: topicValue.replace(/\s+/g, ' ').trim() }
}

/** R13/R14: 1会議分を既存プロファイルへ蒸留し、固定上限へ収める。 */
export async function distillProfile(
  llm: Llm,
  minutesMarkdown: string,
  prev: SpeakerProfile
): Promise<SpeakerProfile> {
  try {
    const response = await llm.client.chat.completions.create({
      model: llm.qualityModel,
      // S30-10: 蒸留も上限を切る(会議終了後の背景処理でCPUを占有しない)
      max_completion_tokens: 800,
      ...(llm.local ? {} : { response_format: { type: 'json_object' as const } }),
      messages: [
        { role: 'system', content: systemPrompt() },
        { role: 'user', content: `次の議事録を抽出してください:\n\n${minutesMarkdown}` }
      ]
    })
    const content = stripThink(response.choices[0]?.message?.content ?? '')
    const distilled = parseDistilled(parseJsonLoose(content))
    if (!distilled) return prev

    const merged: SpeakerProfile = {
      glossary: [...prev.glossary, ...distilled.glossary],
      stylePairs: [...distilled.stylePairs, ...prev.stylePairs],
      topics: distilled.topic ? [distilled.topic, ...prev.topics] : [...prev.topics],
      updatedAt: Date.now()
    }
    return capProfile(merged, MAX_PROFILE_TOKENS)
  } catch {
    return prev
  }
}
