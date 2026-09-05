import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  contentFreeDebugErrorClass,
  contentFreeRendererConsoleLine
} from '../src/main/debugPrivacy'
import { readCompositionRoot } from './helpers/compositionRoot'

describe('S2 initial-market debug privacy', () => {
  it('renderer console転送は本文を出さず、レベルと文字数だけを残す', () => {
    const secret = '顧客の会議で今期の予算は五億円です'
    const line = contentFreeRendererConsoleLine({ level: 'error', message: secret })
    expect(line).toBe(`[renderer:error] messageChars=${[...secret].length}`)
    expect(line).not.toContain(secret)
  })

  it('例外はmessageやpromptではなく安定した分類名だけを返す', () => {
    expect(contentFreeDebugErrorClass(new TypeError('prompt=秘密の本文'))).toBe('TypeError')
    expect(contentFreeDebugErrorClass('秘密の文字列')).toBe('UnknownError')
  })

  it('JIDO_DEBUGは録音opt-inを迂回するWAV/JSONL writerを持たない', () => {
    const source = readCompositionRoot()
    expect(source).not.toContain('dbg-mic-')
    expect(source).not.toContain('dbg-speak-out-')
    expect(source).not.toContain('dbg-vmic-')
    expect(source).not.toContain('dbg-texts-')
    expect(source).not.toContain('dbgMicRec')
  })
})
