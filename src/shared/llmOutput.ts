/**
 * S30-8: LLM出力の安全網(純関数)。
 *
 * オンデバイスの小型モデル(Apple Foundation Models)は、会議の普通の発言でも
 * 安全ガードレールが誤作動して拒否文を返すことがある(実測: 「デフォルトでOS標準の
 * ものを使いたい」程度の内容で "I'm sorry, but I cannot provide a response to this
 * request as it is inappropriate and offensive.")。
 *
 * 通訳は**訳文をそのまま相手に読み上げる**ため、拒否文をそのまま流すと
 * 相手には「あなたの発言は不適切です」と聞こえる。事故になるので必ず弾く。
 */

/** 拒否・弁明の定型。訳文には現れない言い回しだけを対象にする */
const REFUSAL_PATTERNS = [
  /\bI'?m sorry,? but I (can'?t|cannot|won'?t)\b/i,
  /\bI (can'?t|cannot) (provide|assist|help|comply|fulfill|translate)\b/i,
  /\b(inappropriate|offensive|harmful) (content|request|language)\b/i,
  /\bas an AI (language )?model\b/i,
  /申し訳(ありませんが|ございませんが).{0,20}(できません|お答えできません)/,
  /(不適切|不適当)な(内容|表現|要求)/
]

/**
 * モデルの拒否文らしいか。短い訳文が偶然一致しないよう、
 * 「拒否の定型を含む」ことだけを条件にする(内容語では判定しない)。
 */
export function looksLikeRefusal(text: string): boolean {
  const trimmed = text.trim()
  if (trimmed === '') return false
  return REFUSAL_PATTERNS.some((pattern) => pattern.test(trimmed))
}
