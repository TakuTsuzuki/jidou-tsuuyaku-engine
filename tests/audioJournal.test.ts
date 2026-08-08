import { describe, expect, it } from 'vitest'
import { AudioJournal } from '../src/shared/audioJournal'

const buf = (n: number): Buffer => Buffer.from([n])

describe('S1-12: AudioJournal(ロスレスリング)', () => {
  it('push/readの基本: 消費位置から未読フレームをすべて返す', () => {
    const j = new AudioJournal(10)
    j.push(buf(0))
    j.push(buf(1))
    const r1 = j.read(0)
    expect(r1.frames.map((f) => f[0])).toEqual([0, 1])
    expect(r1.dropped).toBe(0)
    j.push(buf(2))
    const r2 = j.read(r1.nextSeq)
    expect(r2.frames.map((f) => f[0])).toEqual([2])
  })

  it('セッション死亡中のフレームが溜まり、復帰後のreadで追い付ける', () => {
    const j = new AudioJournal(100)
    let consumed = 0
    j.push(buf(1))
    const r1 = j.read(consumed)
    consumed = r1.nextSeq
    // セッション死亡中に10フレーム到着
    for (let i = 0; i < 10; i++) j.push(buf(i))
    const r2 = j.read(consumed)
    expect(r2.frames).toHaveLength(10)
    expect(r2.dropped).toBe(0)
  })

  it('容量超過の欠落はdroppedで明示され、以後は最古の保持フレームから読める', () => {
    const j = new AudioJournal(3)
    for (let i = 0; i < 5; i++) j.push(buf(i))
    const r = j.read(0)
    expect(r.dropped).toBe(2)
    expect(r.frames.map((f) => f[0])).toEqual([2, 3, 4])
    expect(r.nextSeq).toBe(5)
  })

  it('未来のseqを渡しても壊れない(空読み)', () => {
    const j = new AudioJournal(3)
    j.push(buf(0))
    const r = j.read(10)
    expect(r.frames).toEqual([])
    expect(r.dropped).toBe(0)
  })
})
