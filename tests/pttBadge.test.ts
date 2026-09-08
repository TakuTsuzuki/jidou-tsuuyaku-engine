import { describe, expect, it } from 'vitest'
import { PTT_KEY_BADGE, pttBadgeLabel } from '@shared/ptt'
import { PTT_KEY_LABEL, type PttKey } from '@shared/types'

const ALL_KEYS: PttKey[] = ['fn', 'rcmd', 'ropt', 'rctrl', 'none']

describe('S31-1: 通訳キーのバッジ表示', () => {
  it('設定値に連動して短縮キーを返す', () => {
    expect(pttBadgeLabel('fn', true)).toBe('Fn')
    expect(pttBadgeLabel('rcmd', true)).toBe('右⌘')
    expect(pttBadgeLabel('ropt', true)).toBe('右⌥')
    expect(pttBadgeLabel('rctrl', true)).toBe('右⌃')
  })

  it('キー未設定は常に⌥Space(実際に効く操作を出す)', () => {
    expect(pttBadgeLabel('none', true)).toBe('⌥Space')
  })

  it('入力監視の権限がなければキー設定に関わらず⌥Spaceへ倒す', () => {
    // 押しても何も起きないキーを表示し続けると原因に辿り着けない
    for (const key of ALL_KEYS) expect(pttBadgeLabel(key, false)).toBe('⌥Space')
  })

  it('全キーにバッジがあり、設定画面の説明文より短い', () => {
    for (const key of ALL_KEYS) {
      expect(PTT_KEY_BADGE[key]).toBeTruthy()
      expect(PTT_KEY_BADGE[key].length).toBeLessThanOrEqual(PTT_KEY_LABEL[key].length)
    }
  })
})

// S60-5: a registered fallback is required; a collision must not advertise a dead key.
it('does not advertise the fallback while another app owns it', () => {
  expect(pttBadgeLabel('fn', false, false)).toBe('')
  expect(pttBadgeLabel('fn', false, true)).toBe('⌥Space')
})
