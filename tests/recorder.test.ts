// S6-10 / R18: 会議音声の録音保存(docs/SPECS.md)
import { describe, expect, it } from 'vitest'
import { buildWavHeader } from '@shared/wav'
import { selectPrunable, shouldPatchHeader } from '../src/main/pipeline/capture/recorder'

describe('S6-10 shouldPatchHeader: WAVヘッダを5秒ごとに更新', () => {
  it('5秒未満では更新せず、境界を含む5秒以上で更新する', () => {
    expect(shouldPatchHeader(1_000, 5_999)).toBe(false)
    expect(shouldPatchHeader(1_000, 6_000)).toBe(true)
    expect(shouldPatchHeader(1_000, 7_000)).toBe(true)
  })
})

describe('R18 buildWavHeader: WAVヘッダ(PCM16 mono)', () => {
  it('RIFF/dataサイズとフォーマットが正しい', () => {
    const h = buildWavHeader(32000, 16000)
    expect(h.length).toBe(44)
    expect(h.toString('ascii', 0, 4)).toBe('RIFF')
    expect(h.readUInt32LE(4)).toBe(36 + 32000)
    expect(h.toString('ascii', 8, 12)).toBe('WAVE')
    expect(h.readUInt16LE(20)).toBe(1) // PCM
    expect(h.readUInt16LE(22)).toBe(1) // mono
    expect(h.readUInt32LE(24)).toBe(16000)
    expect(h.readUInt32LE(28)).toBe(32000) // byte rate = 16k*2
    expect(h.readUInt32LE(40)).toBe(32000) // data size
  })
})

describe('R18 selectPrunable: 上限超過分を古い順に削除', () => {
  const f = (path: string, bytes: number, mtimeMs: number) => ({ path, bytes, mtimeMs })

  it('上限内なら何も削除しない', () => {
    expect(selectPrunable([f('a', 400, 1), f('b', 500, 2)], 1000)).toEqual([])
  })

  it('超過したら古いものから順に、収まるまで削除', () => {
    const files = [f('new', 600, 3), f('old', 600, 1), f('mid', 600, 2)]
    expect(selectPrunable(files, 1300)).toEqual(['old'])
    expect(selectPrunable(files, 700)).toEqual(['old', 'mid'])
  })

  it('入力順に依存しない(mtimeでソート)', () => {
    expect(selectPrunable([f('b', 500, 2), f('a', 600, 1)], 600)).toEqual(['a'])
  })
})
