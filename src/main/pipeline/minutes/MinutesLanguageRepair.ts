import type { Lang, ListenLang } from '@shared/types'
import { minutesProseLanguageMismatch } from '@shared/minutesLanguage'
import type { Translator } from '../translate/Translator'
import { config } from '../../config'

export type MinutesProseFailureReason = 'timeout' | 'cancel' | 'provider' | 'quote' | 'language' | 'field-limit'
export interface MinutesProseFailure {
  field: string
  evidenceIds: string[]
  reason: MinutesProseFailureReason
}
export interface MinutesProseRepairOptions {
  /** Success-only cache owned by the meeting/provider; untranslated drafts stay with the caller. */
  translations?: Map<string, string>
  /**
   * S49-6: この会議の原文が取りうる言語。生成proseの原文言語は断定できないが、FMの入力は
   * この集合の言語だけなので、端末内の言語判定をここへ限定する(AP-105)。
   */
  sourceCandidates?: readonly ListenLang[]
  /** Internal diagnostics only. The returned failure never contains provider text. */
  onFailure?: (failure: MinutesProseFailure, cause?: Error) => void
}
export interface MinutesProseRepairResult {
  draft: Record<string, unknown>
  failures: MinutesProseFailure[]
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
const records = (value: unknown): Array<[number, Record<string, unknown>]> =>
  Array.isArray(value) ? value.flatMap((item, index) => {
    const object = record(item)
    return object ? [[index, object] as [number, Record<string, unknown>]] : []
  }) : []

function failureReason(error: unknown, signal?: AbortSignal): MinutesProseFailureReason {
  if (signal?.aborted) return signal.reason?.name === 'TimeoutError' ? 'timeout' : 'cancel'
  if (error instanceof Error) {
    if (error.name === 'AbortError' || (error.name === 'AppleTranslationError' && 'code' in error && error.code === 'cancelled')) return 'cancel'
    if (error.name === 'TimeoutError' || error.message === 'apple-mt request timeout' || error.message === 'translate-apple ready timeout') return 'timeout'
  }
  return 'provider'
}

/** Repair known generated prose only; keep valid siblings when a field cannot be repaired. */
export async function repairMinutesProse(
  draft: Record<string, unknown>, lang: Lang, originals: ReadonlyMap<string, string>,
  translator: Translator, signal?: AbortSignal, options: MinutesProseRepairOptions = {}
): Promise<MinutesProseRepairResult> {
  const output = structuredClone(draft)
  const failures: MinutesProseFailure[] = []
  const fields: { object: Record<string, unknown>; key: string; path: string; text: string; original: string; evidenceIds: string[]; languageContext?: string }[] = []
  const add = (object: Record<string, unknown>, path: string, keys: string[], ids: unknown, languageContext?: string): void => {
    // Reference/shape validation is the caller's admission stage. Do not translate unknown evidence.
    if (!Array.isArray(ids) || !ids.length || !ids.every(id => typeof id === 'string' && originals.has(id))) return
    const evidenceIds = [...new Set(ids as string[])]
    const original = evidenceIds.map(id => originals.get(id)).join('\n')
    for (const key of keys) {
      const text = object[key]
      if (typeof text === 'string' && minutesProseLanguageMismatch(text, lang, original)) {
        fields.push({ object, key, path: path ? `${path}.${key}` : key, text, original, evidenceIds, languageContext })
      }
    }
  }
  for (const [index, section] of records(output.sections)) {
    const details = records(section.details)
    const ids = [...(Array.isArray(section.evidenceIds) ? section.evidenceIds : []),
      ...details.flatMap(([, detail]) => Array.isArray(detail.evidenceIds) ? detail.evidenceIds : [])]
    // The native translator may resolve a short field's language from its own generated section.
    // Source evidence and attribution metadata never become language-detection context.
    const languageContext = [...new Set([section.title, section.synopsis, section.summary,
      ...details.map(([, detail]) => detail.text)].filter((text): text is string => typeof text === 'string' && !!text.trim()))].join('\n')
    add(section, `sections[${index}]`, ['title', 'synopsis', 'summary'], ids, languageContext)
    for (const [detailIndex, detail] of details) add(detail, `sections[${index}].details[${detailIndex}]`, ['text'], detail.evidenceIds, languageContext)
  }
  for (const kind of ['actions', 'decisions', 'questions', 'participants']) {
    for (const [index, item] of records(output[kind])) add(item, `${kind}[${index}]`, [kind === 'participants' ? 'role' : 'text'], item.evidenceIds)
  }
  add(output, '', ['overview'], [...originals.keys()])
  for (const [index, check] of records(output.checks)) add(check, `checks[${index}]`, ['statement'], check.sourceIds)

  const translated = options.translations ?? new Map<string, string>()
  // A provider failure for repeated prose is shared only for this attempt; the next call can retry.
  const rejected = new Map<string, { reason: MinutesProseFailureReason; cause?: Error }>()
  const fail = (field: typeof fields[number], reason: MinutesProseFailureReason, cause?: Error): void => {
    delete field.object[field.key]
    const failure = { field: field.path, evidenceIds: field.evidenceIds, reason }
    failures.push(failure)
    try { options.onFailure?.(failure, cause) } catch { /* Diagnostics cannot discard completed work. */ }
  }
  let requests = 0
  for (const field of fields) {
    if (signal?.aborted) { fail(field, failureReason(signal.reason, signal), signal.reason instanceof Error ? signal.reason : undefined); continue }
    const quotes = [...field.text.matchAll(/[「“"]([^」”"\n]+)[」”"]/gu)].map(match => match[1])
    // Check each field's own evidence even when another field has cached the same translation.
    if (quotes.some(quote => !field.original.includes(quote))) { fail(field, 'quote'); continue }
    const key = JSON.stringify([lang, field.text, field.languageContext ?? ''])
    const rejection = rejected.get(key)
    if (rejection) { fail(field, rejection.reason, rejection.cause); continue }
    try {
      let text = translated.get(key)
      if (text === undefined) {
        if (requests >= config.liveMinutes.languageRepairMaxFields) { fail(field, 'field-limit'); continue }
        requests++
        text = ''
        for await (const chunk of translator.translateStream({ text: field.text, targetLang: lang, mode: 'subtitle', context: '', signal,
          ...(options.sourceCandidates?.length ? { sourceCandidates: options.sourceCandidates } : {}),
          ...(field.languageContext ? { languageContext: field.languageContext } : {}) })) {
          signal?.throwIfAborted()
          text += chunk
        }
        text = text.trim()
      }
      signal?.throwIfAborted()
      const reason = quotes.some(quote => !text.includes(quote)) ? 'quote'
        : !text || minutesProseLanguageMismatch(text, lang, field.original) ? 'language' : undefined
      if (reason) {
        translated.delete(key)
        rejected.set(key, { reason })
        fail(field, reason)
        continue
      }
      translated.set(key, text)
      field.object[field.key] = text
    } catch (error) {
      const failure = { reason: failureReason(error, signal), cause: error instanceof Error ? error : undefined }
      rejected.set(key, failure)
      fail(field, failure.reason, failure.cause)
    }
  }
  return { draft: output, failures }
}
