export type MinutesFactKind = 'point' | 'decision' | 'action' | 'question'

export function verifiedMinutesFactKind(candidate: MinutesFactKind, quote: string): MinutesFactKind {
  if (candidate === 'point') return candidate
  if (candidate === 'question') {
    return /[?？]\s*$|(?:ですか|ますか|でしょうか|だろうか|なのか|かどうか)[。.!！]?\s*$/iu.test(quote)
      ? candidate
      : 'point'
  }
  if (candidate === 'decision') {
    return /決定|合意|採用|確定|承認|これで進め|方針とする|ことにする|に決め|\bdecid(?:e|ed)|\bagreed?\b|\bapproved?\b|\badopted?\b/iu.test(quote)
      ? candidate
      : 'point'
  }
  return /担当|期限|までに|宿題|対応します|確認します|検討します|実施します|送ります|作成します|進めます|やります|\bwill\b|\bassigned\b|\bdue\b|follow[ -]?up|action item/iu.test(quote)
    ? candidate
    : 'point'
}

