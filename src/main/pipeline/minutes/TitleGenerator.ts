import type { Lang, MeetingBrief, TranscriptSegment } from '@shared/types'
import { LANG_LABEL } from '@shared/types'
import { normalizeMeetingTitle } from '@shared/meetingTitle'
import { config } from '../../config'
import type { Llm } from '../llm'
import { stripThink } from '../llm'

/**
 * S31-4: 会議の内容から短い件名を作る。
 *
 * 日時だけのタイトル(「8/11 19:30 の会議」)は一覧で見分けがつかないのに、
 * 中身(文字起こし)は手元にある。停止後、全文議事録の生成に先立って命名する。
 *
 * R23: 出力言語は**ユーザーの言語**(myLang)。読むのは会議の相手ではなく本人であり、
 * 会議言語に引っ張られると一覧が言語混在になる。特定言語のハードコードはしない。
 */
const system = (lang: Lang): string =>
  `あなたは会議の記録係です。文字起こしを読み、その会議を一覧で見分けるための短い件名を${LANG_LABEL[lang]}で1つだけ作ってください。
制約:
- 出力は件名のみ。前置き・説明・引用符・記号・コードフェンス・改行を含めない
- 日時や「会議」「ミーティング」だけの一般語で終わらせない(何の話だったかが分かる語を必ず含める)
- 文字起こしの1行をそのまま写さない。話題を要約した名詞句にする
- 話者名(me / S1 など)を含めない
- 全角20文字(半角40文字)以内`

/** タイトル生成に渡す文字起こしの上限(先頭と末尾を残す。全文はコストに見合わない) */
const TITLE_ATTEMPTS = 3
const HEAD_SEGMENTS = 40
const TAIL_SEGMENTS = 10

function digest(segments: TranscriptSegment[], local: boolean): string {
  if (local) {
    // 命名は要約用の抜粋で足りる。発言数だけでは長い1発言を制限できない。
    const count = Math.min(segments.length, config.meetingTitle.localSampleSegments)
    const perLine = Math.floor(Math.min(config.meetingTitle.localSourceMaxChars, config.appleFm.maxPromptChars) / count) - 1
    return Array.from({ length: count }, (_, i) => {
      const index = count === 1 ? 0 : Math.round(i * (segments.length - 1) / (count - 1))
      return segments[index].text.slice(0, perLine)
    }).join('\n')
  }
  const lines = segments.map((s) => `${s.speaker}: ${s.text}`)
  if (lines.length <= HEAD_SEGMENTS + TAIL_SEGMENTS) return lines.join('\n')
  return [...lines.slice(0, HEAD_SEGMENTS), '…', ...lines.slice(-TAIL_SEGMENTS)].join('\n')
}

/**
 * 文字起こしから会議タイトルを生成する。使える結果が得られなければnull
 * (呼び出し側は日時タイトルのままにする=命名の失敗で一覧を壊さない)
 */
export async function generateMeetingTitle(
  llm: Llm,
  segments: TranscriptSegment[],
  brief: MeetingBrief,
  lang: Lang
): Promise<string | null> {
  if (segments.length === 0) return null
  // 議題が入力済みならそれ自体が最良の件名(LLMを呼ばない)
  const agenda = normalizeMeetingTitle(brief.agenda ?? '')
  if (agenda) return agenda

  // S30-1既知挙動: Apple FMは同一プロンプトでも稀に unsupportedLanguageOrLocale /
  // ガードレール拒否を返す(会議の文字起こしは日英が混在するため踏みやすい)。
  // simulレーンと同じく再試行で自己回復させる。ここは非同期の後処理なので待てる
  let lastError: Error | null = null
  for (let attempt = 0; attempt < TITLE_ATTEMPTS; attempt++) {
    try {
      const res = await llm.client.chat.completions.create({
        model: llm.fastModel,
        // 件名1行にこれ以上は要らない。オンデバイスFMの暴走生成の上限でもある(S30-10と同趣旨)
        max_completion_tokens: 60,
        messages: [
          { role: 'system', content: system(lang) },
          { role: 'user', content: digest(segments, llm.local) }
        ]
      })
      const title = normalizeMeetingTitle(stripThink(res.choices[0]?.message?.content ?? ''))
      if (title) return title
    } catch (err) {
      lastError = err as Error
    }
  }
  if (lastError) throw lastError
  return null
}
