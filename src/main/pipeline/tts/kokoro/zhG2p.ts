/**
 * S20-7: Mandarin G2P adapted from hexgrad/misaki `zh.py` and
 * `transcription.py`, itself adapted from pinyin-to-ipa (MIT).
 * https://github.com/hexgrad/misaki/blob/main/misaki/zh.py
 * https://github.com/hexgrad/misaki/blob/main/misaki/transcription.py
 */
import { pinyin } from 'pinyin-pro'

const INITIAL_MAPPING: Record<string, string> = {
  b: 'p', c: 'ʦʰ', ch: 'ꭧʰ', d: 't', f: 'f', g: 'k', h: 'x', j: 'ʨ', k: 'kʰ',
  l: 'l', m: 'm', n: 'n', p: 'pʰ', q: 'ʨʰ', r: 'ɻ', s: 's', sh: 'ʂ', t: 'tʰ',
  x: 'ɕ', z: 'ʦ', zh: 'ꭧ'
}

// transcription.pyの各候補リストの先頭だけを採用。U+032F(非音節化)はmisaki同様に除去済み。
const FINAL_MAPPING: Record<string, string> = {
  a: 'a', ai: 'ai', an: 'an', ang: 'aŋ', ao: 'au', e: 'ɤ', ei: 'ei', en: 'ən', eng: 'əŋ',
  i: 'i', ia: 'ja', ian: 'jɛn', iang: 'jaŋ', iao: 'jau', ie: 'je', in: 'in', iou: 'jou',
  ing: 'iŋ', iong: 'jʊŋ', ong: 'ʊŋ', ou: 'ou', u: 'u', uei: 'wei', ua: 'wa',
  uai: 'wai', uan: 'wan', uen: 'wən', uang: 'waŋ', ueng: 'wəŋ', uo: 'wo', o: 'wo',
  ü: 'y', üe: 'ɥe', üan: 'ɥɛn', ün: 'yn'
}

const TONE_MAPPING: Record<number, string> = { 0: '', 1: '→', 2: '↗', 3: '↓', 4: '↘', 5: '' }
const PUNCTUATION: Record<string, string> = {
  '、': ', ', '，': ', ', '。': '. ', '．': '. ', '！': '! ', '：': ': ', '；': '; ', '？': '? ',
  '«': ' “', '»': '” ', '《': ' “', '》': '” ', '「': ' “', '」': '” ', '【': ' “', '】': '” ',
  '（': ' (', '）': ') '
}

function strictFinal(initial: string, final: string): { initial: string; final: string } {
  let i = initial
  let f = final.replace(/[0-5]$/, '').replaceAll('v', 'ü')
  if (i === 'y') {
    i = ''
    const yFinals: Record<string, string> = {
      i: 'i', a: 'ia', an: 'ian', ang: 'iang', ao: 'iao', e: 'ie', in: 'in', ing: 'ing',
      ong: 'iong', ou: 'iou', u: 'ü', ue: 'üe', uan: 'üan', un: 'ün'
    }
    f = yFinals[f] ?? f
  } else if (i === 'w') {
    i = ''
    const wFinals: Record<string, string> = {
      u: 'u', a: 'ua', ai: 'uai', an: 'uan', ang: 'uang', ei: 'uei', en: 'uen',
      eng: 'ueng', o: 'uo'
    }
    f = wFinals[f] ?? f
  } else {
    if (f === 'iu') f = 'iou'
    else if (f === 'ui') f = 'uei'
    else if (f === 'un') f = 'uen'
    if (['j', 'q', 'x'].includes(i)) {
      if (f === 'u') f = 'ü'
      else if (f === 'ue') f = 'üe'
      else if (f === 'uan') f = 'üan'
      else if (f === 'uen') f = 'ün'
    }
  }
  return { initial: i, final: f }
}

function syllableToIpa(initial: string, final: string, tone: number, fullPinyin: string): string {
  const base = fullPinyin.replace(/[0-5]$/, '')
  const special: Record<string, string> = { hm: 'hm', hng: 'hŋ', m: 'm', n: 'n', ng: 'ŋ', io: 'jɔ', 'ê': 'ɛ', er: 'ɚ', o: 'ɔ' }
  if (special[base]) return `${special[base]}${TONE_MAPPING[tone] ?? ''}`

  const strict = strictFinal(initial, final)
  let finalIpa: string | undefined
  if (strict.final === 'i' && ['zh', 'ch', 'sh', 'r'].includes(strict.initial)) finalIpa = 'ɻ'
  else if (strict.final === 'i' && ['z', 'c', 's'].includes(strict.initial)) finalIpa = 'ɹ'
  else finalIpa = FINAL_MAPPING[strict.final]
  if (!finalIpa) return ''
  return `${INITIAL_MAPPING[strict.initial] ?? ''}${finalIpa}${TONE_MAPPING[tone] ?? ''}`
}

/** legacy経路相当: 儿化・変調・独自数字正規化を行わず、文字順にIPA化する。 */
export function zhG2p(text: string): string {
  if (text.trim() === '') return ''
  const items = pinyin(text, { type: 'all', toneType: 'num', toneSandhi: false })
  let out = ''
  for (const item of items) {
    if (item.isZh) out += syllableToIpa(item.initial, item.final, item.num, item.pinyin)
    else if (PUNCTUATION[item.origin] !== undefined) out += PUNCTUATION[item.origin]
    else if (/\d/.test(item.origin)) continue
    else out += item.origin
  }
  return out.replace(/\s+/g, ' ').trim()
}
