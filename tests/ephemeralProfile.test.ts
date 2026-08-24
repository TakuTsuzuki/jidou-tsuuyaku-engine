import { describe, expect, it } from 'vitest'
import { defaultTmpRoots, isEphemeralUserData } from '@shared/ephemeralProfile'

describe('S42-4: 使い捨てuserData判定(検証インスタンスの誤認防止)', () => {
  const roots = defaultTmpRoots('/var/folders/ab/T')

  it('検証ハーネスの--user-data-dir(/private/tmp配下)を検出する', () => {
    // 2026-08-23実地: 署名検証スモークが放置したインスタンスのuserData
    expect(isEphemeralUserData('/private/tmp/jido-personal-final.lnZjOQ', roots)).toBe(true)
    expect(isEphemeralUserData('/tmp/jido-runtime-audio-xyz', roots)).toBe(true)
    expect(isEphemeralUserData('/var/folders/ab/T/jido-cloud-credential-1', roots)).toBe(true)
  })

  it('正規のuserDataは検出しない', () => {
    expect(
      isEphemeralUserData('/Users/taku/Library/Application Support/自動通訳くん', roots)
    ).toBe(false)
    // 前方一致の誤爆をしない(/tmpfoo は /tmp 配下ではない)
    expect(isEphemeralUserData('/tmpfoo/data', roots)).toBe(false)
  })
})
