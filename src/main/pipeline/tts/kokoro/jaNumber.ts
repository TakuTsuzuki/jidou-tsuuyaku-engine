const DIGITS = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'] as const
const GROUP_UNITS = ['', '万', '億', '兆'] as const

function groupToKanji(value: number): string {
  if (value === 0) return ''
  const places = [1000, 100, 10, 1] as const
  const units = ['千', '百', '十', ''] as const
  let rest = value
  let out = ''
  for (let i = 0; i < places.length; i++) {
    const digit = Math.floor(rest / places[i])
    rest %= places[i]
    if (digit === 0) continue
    if (digit !== 1 || places[i] === 1) out += DIGITS[digit]
    out += units[i]
  }
  return out
}

/** S20-7: 0〜9999兆の符号なし整数を日本語の位取り漢数字へ変換する。 */
export function japaneseIntegerToKanji(digits: string): string {
  const normalized = digits.replace(/^0+(?=\d)/, '')
  if (!/^\d+$/.test(normalized)) throw new Error(`invalid Japanese number: ${digits}`)
  if (normalized.length > 16) throw new Error(`Japanese number exceeds 9999兆: ${digits}`)
  if (/^0+$/.test(normalized)) return DIGITS[0]

  const padded = normalized.padStart(Math.ceil(normalized.length / 4) * 4, '0')
  const groups = padded.match(/\d{4}/g) ?? []
  return groups
    .map((group, index) => {
      const value = Number(group)
      if (value === 0) return ''
      const unitIndex = groups.length - index - 1
      return `${groupToKanji(value)}${GROUP_UNITS[unitIndex]}`
    })
    .join('')
}

/** S20-7: 整数部は位取り、小数部は一桁ずつ「点」付きで読む。 */
export function japaneseNumberToKanji(value: string): string {
  const normalized = value.normalize('NFKC').replaceAll(',', '')
  const match = /^(\d+)(?:\.(\d+))?$/.exec(normalized)
  if (!match) throw new Error(`invalid Japanese number: ${value}`)
  const integer = japaneseIntegerToKanji(match[1])
  const decimal = match[2]
  return decimal ? `${integer}点${[...decimal].map((d) => DIGITS[Number(d)]).join('')}` : integer
}

/** 文中のASCII/全角数字列をkuromojiが自然に読める漢数字へ正規化する。 */
export function normalizeJapaneseNumbers(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/\d[\d,]*(?:\.\d+)?/g, (number) => japaneseNumberToKanji(number))
}
