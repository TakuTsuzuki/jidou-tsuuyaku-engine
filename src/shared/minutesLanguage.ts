import type { Lang } from './types'

/** Detect obvious script drift, not semantic correctness or all Latin-language mismatches. */
export function minutesProseLanguageMismatch(text: string, lang: Lang, source = ''): boolean {
  // Keep explicitly quoted original terms only when they really occur in the input.
  const prose = text.replace(/[「“"]([^」”"\n]+)[」”"]/gu, (quote, inner: string) =>
    source.includes(inner) ? '' : quote)
  const scripts = {
    kana: /[\p{Script=Hiragana}\p{Script=Katakana}]/gu,
    han: /\p{Script=Han}/gu,
    hangul: /\p{Script=Hangul}/gu,
    arabic: /\p{Script=Arabic}/gu,
    devanagari: /\p{Script=Devanagari}/gu
  }
  const allowed = lang === 'ja' ? ['kana', 'han'] : lang === 'zh' ? ['han']
    : lang === 'ko' ? ['hangul', 'han'] : lang === 'ar' ? ['arabic']
      : lang === 'hi' ? ['devanagari'] : []
  for (const [name, script] of Object.entries(scripts)) {
    if (!allowed.includes(name) && script.test(prose)) return true
  }
  if (allowed.length === 0) return false
  // Acronyms/names are fine. A whole foreign clause is not target-language prose.
  return prose.split(/[。！？.!?\n]/u).some((sentence) => {
    const words = sentence.match(/[A-Za-z]+(?:['’-][A-Za-z]+)*/gu) ?? []
    const local = allowed.reduce((count, name) => count + (sentence.match(scripts[name as keyof typeof scripts])?.length ?? 0), 0)
    const englishSentence = /\b[a-z]+(?:['’-][a-z]+)?\s+(?:is|are|was|were|will|has|have)\s+[a-z]+\b/u.test(sentence)
    if (englishSentence) return true
    if (local === 0 && words.length >= 2 && words.every(word => /^[a-z]+(?:['’-][a-z]+)*$/u.test(word))) return true
    const foreignClause = words.length >= 6 || (local === 0 && (words.length >= 3 ||
      (words.length >= 2 && /\b(?:we|they|this|that|the|is|are|was|were|will|has|have)\b/iu.test(sentence))))
    return foreignClause && words.join('').length > local
  })
}

const unavailable: Record<Lang, [string, string]> = {
  ja: ['未要約の発言', 'この区間は指定言語で要約できませんでした。原文は文字起こしで確認できます。'],
  en: ['Unsummarized statements', 'This passage could not be summarized in the selected language. See the transcript for the source.'],
  zh: ['尚未摘要的发言', '无法使用所选语言总结此段内容。原文请参阅文字记录。'],
  ko: ['요약되지 않은 발언', '선택한 언어로 이 구간을 요약하지 못했습니다. 원문은 대화 기록에서 확인할 수 있습니다.'],
  es: ['Intervenciones sin resumir', 'No se pudo resumir este fragmento en el idioma seleccionado. Consulte la transcripción.'],
  fr: ['Interventions non résumées', 'Ce passage n’a pas pu être résumé dans la langue choisie. Consultez la transcription.'],
  de: ['Nicht zusammengefasste Aussagen', 'Dieser Abschnitt konnte nicht in der gewählten Sprache zusammengefasst werden. Siehe Transkript.'],
  pt: ['Falas não resumidas', 'Não foi possível resumir este trecho no idioma selecionado. Consulte a transcrição.'],
  hi: ['असारांशित कथन', 'इस भाग का चयनित भाषा में सारांश नहीं बनाया जा सका। मूल पाठ के लिए प्रतिलेख देखें।'],
  id: ['Pernyataan belum diringkas', 'Bagian ini belum dapat diringkas dalam bahasa yang dipilih. Lihat transkrip untuk teks sumber.'],
  vi: ['Phát biểu chưa được tóm tắt', 'Không thể tóm tắt đoạn này bằng ngôn ngữ đã chọn. Xem bản chép lời để đọc nội dung gốc.'],
  ar: ['أقوال لم يتم تلخيصها', 'تعذر تلخيص هذا المقطع باللغة المحددة. يُرجى الرجوع إلى النص الأصلي في سجل المحادثة.']
}

export function minutesUnavailableText(lang: Lang): [string, string] { return unavailable[lang] }
