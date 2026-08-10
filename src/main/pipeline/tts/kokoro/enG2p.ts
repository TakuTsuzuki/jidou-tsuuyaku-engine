/**
 * S20-7: English G2P adapted from hexgrad/kokoro kokoro.js `phonemize.js`
 * (Apache-2.0), backed by the `phonemizer` espeak-ng WASM wrapper.
 * https://github.com/hexgrad/kokoro/blob/main/kokoro.js/src/phonemize.js
 *
 * LICENSE NOTE: espeak-ng itself is GPLv3. Commercial distribution must be
 * reassessed; this dependency is only used for en TTS and can be removed
 * without affecting ja/zh.
 */
import { phonemize as espeakPhonemize } from 'phonemizer'

function splitNumber(match: string): string {
  if (match.includes('.')) return match
  if (match.includes(':')) {
    const [hour, minute] = match.split(':').map(Number)
    if (minute === 0) return `${hour} o'clock`
    if (minute < 10) return `${hour} oh ${minute}`
    return `${hour} ${minute}`
  }
  const year = Number.parseInt(match.slice(0, 4), 10)
  if (year < 1100 || year % 1000 < 10) return match
  const left = match.slice(0, 2)
  const right = Number.parseInt(match.slice(2, 4), 10)
  const suffix = match.endsWith('s') ? 's' : ''
  if (year % 1000 >= 100 && year % 1000 <= 999) {
    if (right === 0) return `${left} hundred${suffix}`
    if (right < 10) return `${left} oh ${right}${suffix}`
  }
  return `${left} ${right}${suffix}`
}

function flipMoney(match: string): string {
  const bill = match[0] === '$' ? 'dollar' : 'pound'
  const value = match.slice(1)
  if (Number.isNaN(Number(value))) return `${value} ${bill}s`
  if (!match.includes('.')) return `${value} ${bill}${value === '1' ? '' : 's'}`
  const [whole, decimal] = value.split('.')
  const coinsValue = Number.parseInt(decimal.padEnd(2, '0'), 10)
  const coins =
    match[0] === '$'
      ? coinsValue === 1
        ? 'cent'
        : 'cents'
      : coinsValue === 1
        ? 'penny'
        : 'pence'
  return `${whole} ${bill}${whole === '1' ? '' : 's'} and ${coinsValue} ${coins}`
}

function pointNumber(match: string): string {
  const [whole, decimal] = match.split('.')
  return `${whole} point ${[...decimal].join(' ')}`
}

/** kokoro.jsの数字・通貨・時刻を含むテキスト正規化。 */
export function normalizeEnglishText(text: string): string {
  return text
    .replace(/[‘’]/g, "'")
    .replace(/«/g, '“')
    .replace(/»/g, '”')
    .replace(/[“”]/g, '"')
    .replace(/\(/g, '«')
    .replace(/\)/g, '»')
    .replace(/、/g, ', ')
    .replace(/。/g, '. ')
    .replace(/！/g, '! ')
    .replace(/，/g, ', ')
    .replace(/：/g, ': ')
    .replace(/；/g, '; ')
    .replace(/？/g, '? ')
    .replace(/[^\S \n]/g, ' ')
    .replace(/ +/g, ' ')
    .replace(/(?<=\n) +(?=\n)/g, '')
    .replace(/\bD[Rr]\.(?= [A-Z])/g, 'Doctor')
    .replace(/\b(?:Mr\.|MR\.(?= [A-Z]))/g, 'Mister')
    .replace(/\b(?:Ms\.|MS\.(?= [A-Z]))/g, 'Miss')
    .replace(/\b(?:Mrs\.|MRS\.(?= [A-Z]))/g, 'Mrs')
    .replace(/\betc\.(?! [A-Z])/gi, 'etc')
    .replace(/\b(y)eah?\b/gi, "$1e'a")
    .replace(/\d*\.\d+|\b\d{4}s?\b|(?<!:)\b(?:[1-9]|1[0-2]):[0-5]\d\b(?!:)/g, splitNumber)
    .replace(/(?<=\d),(?=\d)/g, '')
    .replace(/[$£]\d+(?:\.\d+)?(?: hundred| thousand| (?:[bm]|tr)illion)*\b|[$£]\d+\.\d\d?\b/gi, flipMoney)
    .replace(/\d*\.\d+/g, pointNumber)
    .replace(/(?<=\d)-(?=\d)/g, ' to ')
    .replace(/(?<=\d)S/g, ' S')
    .replace(/(?<=[BCDFGHJ-NP-TV-Z])'?s\b/g, "'S")
    .replace(/(?<=X')S\b/g, 's')
    .replace(/(?:[A-Za-z]\.){2,} [a-z]/g, (match) => match.replace(/\./g, '-'))
    .replace(/(?<=[A-Z])\.(?=[A-Z])/gi, '-')
    .trim()
}

const PUNCTUATION_PATTERN = /(\s*[;:,.!?¡¿—…"«»“”(){}\[\]]+\s*)+/g

/** espeak-ng WASMをen-usで実行し、Kokoro固有の音素後処理を適用する。 */
export async function enG2p(text: string): Promise<string> {
  const normalized = normalizeEnglishText(text)
  const sections: Array<{ punctuation: boolean; text: string }> = []
  let previous = 0
  for (const match of normalized.matchAll(PUNCTUATION_PATTERN)) {
    if (previous < (match.index ?? 0)) {
      sections.push({ punctuation: false, text: normalized.slice(previous, match.index) })
    }
    sections.push({ punctuation: true, text: match[0] })
    previous = (match.index ?? 0) + match[0].length
  }
  if (previous < normalized.length) sections.push({ punctuation: false, text: normalized.slice(previous) })

  const phonemes = (
    await Promise.all(
      sections.map(async (section) =>
        section.punctuation ? section.text : (await espeakPhonemize(section.text, 'en-us')).join(' ')
      )
    )
  ).join('')
  return phonemes
    .replace(/kəkˈoːɹoʊ/g, 'kˈoʊkəɹoʊ')
    .replace(/kəkˈɔːɹəʊ/g, 'kˈəʊkəɹəʊ')
    .replace(/ʲ/g, 'j')
    .replace(/r/g, 'ɹ')
    .replace(/x/g, 'k')
    .replace(/ɬ/g, 'l')
    .replace(/(?<=[a-zɹː])(?=hˈʌndɹɪd)/g, ' ')
    .replace(/ z(?=[;:,.!?¡¿—…"«»“” ]|$)/g, 'z')
    .replace(/(?<=nˈaɪn)ti(?!ː)/g, 'di')
    .trim()
}
