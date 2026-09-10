import type { Lang } from '@shared/types'
import { LANG_LABEL } from '@shared/types'
import type { Llm } from '../llm'
import { parseJsonLoose, stripThink } from '../jsonOutput'
import { capProfile } from './tokens'
import type { SpeakerProfile } from './types'

const MAX_PROFILE_TOKENS = 2000

const systemPrompt = (sourceLangName: string, targetLangName: string): string => `あなたは会議議事録から、次回以降の通訳に役立つ小さな話者プロファイルを抽出します。
以下のJSON形式だけを返してください:
{
  "glossary": [{ "term": "固有名詞または専門用語", "translation": "議事録中の対訳" }],
  "stylePairs": [{ "source": "話者meの${sourceLangName}の発言", "target": "対応する${targetLangName}の表現" }],
  "topic": "この会議のトピックを表す1行要約"
}
用語集には議事録から根拠のある固有名詞・専門用語と対訳だけを入れてください。
stylePairsは話者「me」の発言だけから抽出し、${sourceLangName}→${targetLangName}のペアを最大5件にしてください。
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

  // R23/CORE-5: 新形式{source,target}を正とし、旧形式{ja,en}もLLM出力として受理する
  // (小型モデルは指示に反して旧キー名を返すことがある)
  const stylePairs = value.stylePairs
    .map((entry) => {
      if (typeof entry !== 'object' || entry === null) return null
      const record = entry as Record<string, unknown>
      const source = typeof record.source === 'string' ? record.source : record.ja
      const target = typeof record.target === 'string' ? record.target : record.en
      if (typeof source !== 'string' || typeof target !== 'string') return null
      return { source: source.trim(), target: target.trim() }
    })
    .filter((pair): pair is { source: string; target: string } => !!pair)
    .filter(({ source, target }) => source.length > 0 && target.length > 0)
    .slice(0, 5)

  return { glossary, stylePairs, topic: topicValue.replace(/\s+/g, ' ').trim() }
}

/** R13/R14: 1会議分を既存プロファイルへ蒸留し、固定上限へ収める。 */
export async function distillProfile(
  llm: Llm,
  minutesMarkdown: string,
  prev: SpeakerProfile,
  /** R23/CORE-5: 抽出対象の言語ペア。既定ja→enを埋め込まない */
  langs: { source: Lang; target: Lang } = { source: 'ja', target: 'en' }
): Promise<SpeakerProfile> {
  try {
    const response = await llm.client.chat.completions.create({
      model: llm.qualityModel,
      // S30-10: 蒸留も上限を切る(会議終了後の背景処理でCPUを占有しない)
      max_completion_tokens: 800,
      ...(llm.local ? {} : { response_format: { type: 'json_object' as const } }),
      messages: [
        { role: 'system', content: systemPrompt(LANG_LABEL[langs.source], LANG_LABEL[langs.target]) },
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
