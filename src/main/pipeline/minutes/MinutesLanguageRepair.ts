import type { Lang } from '@shared/types'
import { minutesProseLanguageMismatch } from '@shared/minutesLanguage'
import type { Translator } from '../translate/Translator'
import { config } from '../../config'

export class MinutesLanguageRepairError extends Error {
  constructor() { super('Minutes prose language repair failed') }
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
const records = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.flatMap(item => record(item) ? [record(item)!] : []) : []

/** Repair generated prose only. References and source text never enter the translator. */
export async function repairMinutesProse(
  draft: Record<string, unknown>, lang: Lang, originals: ReadonlyMap<string, string>,
  translator: Translator, signal?: AbortSignal
): Promise<Record<string, unknown>> {
  const output = structuredClone(draft)
  const fields: { object: Record<string, unknown>; key: string; text: string; original: string }[] = []
  const originalFor = (ids: unknown): string | undefined => Array.isArray(ids) && ids.length &&
    ids.every(id => typeof id === 'string' && originals.has(id))
    ? ids.map(id => originals.get(id)).join('\n') : undefined
  const add = (object: Record<string, unknown>, keys: string[], original: string | undefined): void => {
    if (original === undefined) return // Invalid references remain for the existing validator to reject.
    for (const key of keys) {
      const text = object[key]
      if (typeof text === 'string' && minutesProseLanguageMismatch(text, lang, original)) fields.push({ object, key, text, original })
    }
  }
  for (const section of records(output.sections)) {
    const details = records(section.details)
    const ids = [...(Array.isArray(section.evidenceIds) ? section.evidenceIds : []),
      ...details.flatMap(detail => Array.isArray(detail.evidenceIds) ? detail.evidenceIds : [])]
    add(section, ['title', 'synopsis', 'summary'], originalFor(ids))
    for (const detail of details) add(detail, ['text'], originalFor(detail.evidenceIds))
  }
  for (const kind of ['actions', 'decisions', 'questions', 'participants']) {
    for (const item of records(output[kind])) add(item, [kind === 'participants' ? 'role' : 'text'], originalFor(item.evidenceIds))
  }
  add(output, ['overview'], [...originals.values()].join('\n'))
  for (const check of records(output.checks)) add(check, ['statement'], originalFor(check.sourceIds))

  try {
    if (fields.length > config.liveMinutes.languageRepairMaxFields) throw new MinutesLanguageRepairError()
    const translated = new Map<string, string>()
    for (const field of fields) {
      signal?.throwIfAborted()
      const quotes = [...field.text.matchAll(/[「“"]([^」”"\n]+)[」”"]/gu)].map(match => match[1])
      // Translating an invented quotation would hide its missing source attribution.
      if (quotes.some(quote => !field.original.includes(quote))) throw new MinutesLanguageRepairError()
      let text = translated.get(field.text)
      if (text === undefined) {
        text = ''
        for await (const chunk of translator.translateStream({ text: field.text, targetLang: lang, mode: 'subtitle', context: '', signal })) {
          signal?.throwIfAborted()
          text += chunk
        }
        text = text.trim()
        translated.set(field.text, text)
      }
      signal?.throwIfAborted()
      if (!text || minutesProseLanguageMismatch(text, lang, field.original) || quotes.some(quote => !text.includes(quote))) throw new MinutesLanguageRepairError()
      field.object[field.key] = text
    }
    return output
  } catch { throw new MinutesLanguageRepairError() }
}
