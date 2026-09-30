import type { Lang } from './types'

/**
 * D-8(監査 2026-09-29)/CORE-5: 言語ごとに本文として許す文字体系の単一表。議事録の言語ずれ検出と、
 * 用語集の訳語が訳先と両立するかの判定が共有する(ラテン文字は全言語で許す=固有名・略語)。
 */
const SCRIPTS = {
  kana: /[\p{Script=Hiragana}\p{Script=Katakana}]/u,
  han: /\p{Script=Han}/u,
  hangul: /\p{Script=Hangul}/u,
  arabic: /\p{Script=Arabic}/u,
  devanagari: /\p{Script=Devanagari}/u
} as const

export type NonLatinScript = keyof typeof SCRIPTS

export function allowedScripts(lang: Lang): readonly NonLatinScript[] {
  return lang === 'ja' ? ['kana', 'han'] : lang === 'zh' ? ['han']
    : lang === 'ko' ? ['hangul', 'han'] : lang === 'ar' ? ['arabic']
      : lang === 'hi' ? ['devanagari'] : []
}

/** その言語の本文に無いはずの文字体系を含むか */
export function containsForeignScript(text: string, lang: Lang): boolean {
  const allowed = allowedScripts(lang)
  return (Object.entries(SCRIPTS) as Array<[NonLatinScript, RegExp]>)
    .some(([name, script]) => !allowed.includes(name) && script.test(text))
}

/** 許された非ラテン文字体系の文字数(議事録の言語ずれ検出が使う) */
export function allowedScriptCharacters(text: string, lang: Lang): number {
  return allowedScripts(lang).reduce((count, name) =>
    count + (text.match(new RegExp(SCRIPTS[name].source, 'gu'))?.length ?? 0), 0)
}
