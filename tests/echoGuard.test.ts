import { describe, expect, it } from 'vitest'
import { TtsEchoGuard } from '../src/shared/echoGuard'

const cfg = { windowMs: 30_000 }

describe('S4-2(v3): TTSエコーガード(意味層)', () => {
  it('送出済み訳文と同文の相手finalを窓内で破棄する', () => {
    const g = new TtsEchoGuard(cfg)
    g.recordSpoken('We should finalize the budget by Friday.', 1000)
    expect(g.isEcho('We should finalize the budget by Friday.', 5000)).toBe(true)
  })

  it('軽微な差(句読点・大文字小文字)でも類似としてエコー判定する', () => {
    const g = new TtsEchoGuard(cfg)
    g.recordSpoken('We should finalize the budget by Friday.', 1000)
    expect(g.isEcho('we should finalize the budget by friday', 5000)).toBe(true)
  })

  it('窓(30秒)を過ぎた送出訳文は照合対象にしない', () => {
    const g = new TtsEchoGuard(cfg)
    g.recordSpoken('We should finalize the budget by Friday.', 1000)
    expect(g.isEcho('We should finalize the budget by Friday.', 32_000)).toBe(false)
  })

  it('無関係な相手の通常発話は素通りする', () => {
    const g = new TtsEchoGuard(cfg)
    g.recordSpoken('We should finalize the budget by Friday.', 1000)
    expect(g.isEcho('What time is the meeting tomorrow?', 5000)).toBe(false)
  })

  it('何も送出していなければ判定しない', () => {
    const g = new TtsEchoGuard(cfg)
    expect(g.isEcho('Anything at all', 1000)).toBe(false)
  })
})
