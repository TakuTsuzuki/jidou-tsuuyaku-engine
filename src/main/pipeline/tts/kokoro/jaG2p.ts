/**
 * S20-7: Japanese G2P adapted from hexgrad/misaki `misaki/cutlet.py`.
 * cutlet is derived from polm/cutlet (MIT); misaki is Apache-2.0.
 * https://github.com/hexgrad/misaki/blob/main/misaki/cutlet.py
 *
 * Known limitation retained from cutlet: mixed ASCII words pass through without
 * English phonemization, so their pronunciation is lower quality than enG2p.
 */
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import * as kuromoji from 'kuromoji'
import { normalizeJapaneseNumbers } from './jaNumber'

const HEPBURN: Record<string, string> = {
  ぁ: 'a', あ: 'a', ぃ: 'i', い: 'i', ぅ: 'ɯ', う: 'ɯ', ぇ: 'e', え: 'e', ぉ: 'o', お: 'o',
  か: 'ka', が: 'ɡa', き: 'kʲi', ぎ: 'ɡʲi', く: 'kɯ', ぐ: 'ɡɯ', け: 'ke', げ: 'ɡe', こ: 'ko', ご: 'ɡo',
  さ: 'sa', ざ: 'ʣa', し: 'ɕi', じ: 'ʥi', す: 'sɨ', ず: 'zɨ', せ: 'se', ぜ: 'ʣe', そ: 'so', ぞ: 'ʣo',
  た: 'ta', だ: 'da', ち: 'ʨi', ぢ: 'ʥi', つ: 'ʦɨ', づ: 'zɨ', て: 'te', で: 'de', と: 'to', ど: 'do',
  な: 'na', に: 'ɲi', ぬ: 'nɯ', ね: 'ne', の: 'no',
  は: 'ha', ば: 'ba', ぱ: 'pa', ひ: 'çi', び: 'bʲi', ぴ: 'pʲi', ふ: 'ɸɯ', ぶ: 'bɯ', ぷ: 'pɯ',
  へ: 'he', べ: 'be', ぺ: 'pe', ほ: 'ho', ぼ: 'bo', ぽ: 'po',
  ま: 'ma', み: 'mʲi', む: 'mɯ', め: 'me', も: 'mo',
  ゃ: 'ja', や: 'ja', ゅ: 'jɯ', ゆ: 'jɯ', ょ: 'jo', よ: 'jo',
  ら: 'ɾa', り: 'ɾʲi', る: 'ɾɯ', れ: 'ɾe', ろ: 'ɾo',
  ゎ: 'βa', わ: 'βa', ゐ: 'i', ゑ: 'e', を: 'o', ゔ: 'vɯ', ゕ: 'ka', ゖ: 'ke',
  ヷ: 'va', ヸ: 'vʲi', ヹ: 've', ヺ: 'vo',
  いぇ: 'je', うぃ: 'βi', うぇ: 'βe', うぉ: 'βo',
  きぇ: 'kʲe', きゃ: 'kʲa', きゅ: 'kʲɨ', きょ: 'kʲo',
  ぎゃ: 'ɡʲa', ぎゅ: 'ɡʲɨ', ぎょ: 'ɡʲo',
  くぁ: 'kᵝa', くぃ: 'kᵝi', くぇ: 'kᵝe', くぉ: 'kᵝo',
  ぐぁ: 'ɡᵝa', ぐぃ: 'ɡᵝi', ぐぇ: 'ɡᵝe', ぐぉ: 'ɡᵝo',
  しぇ: 'ɕe', しゃ: 'ɕa', しゅ: 'ɕɨ', しょ: 'ɕo',
  じぇ: 'ʥe', じゃ: 'ʥa', じゅ: 'ʥɨ', じょ: 'ʥo',
  ちぇ: 'ʨe', ちゃ: 'ʨa', ちゅ: 'ʨɨ', ちょ: 'ʨo',
  ぢゃ: 'ʥa', ぢゅ: 'ʥɨ', ぢょ: 'ʥo',
  つぁ: 'ʦa', つぃ: 'ʦʲi', つぇ: 'ʦe', つぉ: 'ʦo',
  てぃ: 'tʲi', てゅ: 'tʲɨ', でぃ: 'dʲi', でゅ: 'dʲɨ', とぅ: 'tɯ', どぅ: 'dɯ',
  にぇ: 'ɲe', にゃ: 'ɲa', にゅ: 'ɲɨ', にょ: 'ɲo',
  ひぇ: 'çe', ひゃ: 'ça', ひゅ: 'çɨ', ひょ: 'ço',
  びゃ: 'bʲa', びゅ: 'bʲɨ', びょ: 'bʲo', ぴゃ: 'pʲa', ぴゅ: 'pʲɨ', ぴょ: 'pʲo',
  ふぁ: 'ɸa', ふぃ: 'ɸʲi', ふぇ: 'ɸe', ふぉ: 'ɸo', ふゅ: 'ɸʲɨ', ふょ: 'ɸʲo',
  みゃ: 'mʲa', みゅ: 'mʲɨ', みょ: 'mʲo', りゃ: 'ɾʲa', りゅ: 'ɾʲɨ', りょ: 'ɾʲo',
  ゔぁ: 'va', ゔぃ: 'vʲi', ゔぇ: 've', ゔぉ: 'vo', ゔゅ: 'bʲɨ', ゔょ: 'bʲo',
  '。': '.', '、': ',', '？': '?', '！': '!', '「': '“', '」': '”', '『': '“', '』': '”',
  '：': ':', '；': ';', '（': '(', '）': ')', '《': '(', '》': ')', '【': '[', '】': ']',
  '・': ' ', '，': ',', '～': '—', '〜': '—', '—': '—', '«': '“', '»': '”', '゚': '', '゙': ''
}

const SUTEGANA = new Set([...'ゃゅょぁぃぅぇぉ'])
const nodeRequire = createRequire(import.meta.url)
const defaultDicPath = join(dirname(nodeRequire.resolve('kuromoji')), '../dict')
let tokenizerPromise: Promise<kuromoji.Tokenizer<kuromoji.IpadicFeatures>> | null = null

export function prepareJaG2p(
  dicPath: string = defaultDicPath
): Promise<kuromoji.Tokenizer<kuromoji.IpadicFeatures>> {
  if (!tokenizerPromise) {
    tokenizerPromise = new Promise((resolve, reject) => {
      kuromoji.builder({ dicPath }).build((error, tokenizer) => {
        if (error) reject(error)
        else resolve(tokenizer)
      })
    })
  }
  return tokenizerPromise
}

function kataToHira(text: string): string {
  return [...text]
    .map((char) => {
      const code = char.codePointAt(0) as number
      return code >= 0x30a1 && code <= 0x30f6 ? String.fromCodePoint(code - 0x60) : char
    })
    .join('')
}

function nextMapping(chars: string[], index: number): string | undefined {
  const pair = `${chars[index] ?? ''}${chars[index + 1] ?? ''}`
  return HEPBURN[pair] ?? HEPBURN[chars[index]]
}

/** cutletの隣接かな規則を適用する純関数。入力はひらがな/ASCII/句読点。 */
export function kanaToIpa(input: string): string {
  const chars = [...input]
  let out = ''
  for (let i = 0; i < chars.length; i++) {
    const char = chars[i]
    const pair = `${char}${chars[i + 1] ?? ''}`
    if (HEPBURN[pair] !== undefined) {
      out += HEPBURN[pair]
      i++
      continue
    }
    if (chars[i + 1] && SUTEGANA.has(chars[i + 1])) {
      if (char !== 'っ') {
        const base = HEPBURN[char]
        const small = HEPBURN[chars[i + 1]]
        if (base && small) out += `${base.slice(0, -1)}${small}`
      }
      i++
      continue
    }
    if (SUTEGANA.has(char)) continue
    if (char === 'ー') {
      out += 'ː'
      continue
    }
    if (char === 'っ') {
      if (nextMapping(chars, i + 1)) out += 'ʔ'
      continue
    }
    if (char === 'ん') {
      const next = nextMapping(chars, i + 1)
      if (next?.[0] && 'mpb'.includes(next[0])) out += 'm'
      else if (next?.[0] && 'kɡ'.includes(next[0])) out += 'ŋ'
      else if (next && ['ɲ', 'ʨ', 'ʥ'].some((prefix) => next.startsWith(prefix))) out += 'ɲ'
      else if (next?.[0] && 'ntdɾz'.includes(next[0])) out += 'n'
      else out += 'ɴ'
      continue
    }
    if (HEPBURN[char] !== undefined) out += HEPBURN[char]
    else if (/^[\x00-\x7f]$/.test(char)) out += char
  }
  return out
}

/** kuromoji/IPADICの発音形をcutlet IPAへ変換する。アクセント情報は付与しない。 */
export async function jaG2p(text: string): Promise<string> {
  if (text.trim() === '') return ''
  const normalized = normalizeJapaneseNumbers(text)
  const tokenizer = await prepareJaG2p()
  const reading = tokenizer
    .tokenize(normalized)
    .map((token) => kataToHira(token.pronunciation ?? token.reading ?? token.surface_form))
    .join('')
  return kanaToIpa(reading)
    .replace(/\s*([,.?!:;])\s*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}
