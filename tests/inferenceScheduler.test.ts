import { describe, expect, it, vi } from 'vitest'
import { InferenceScheduler, type InferenceJob } from '../src/main/pipeline/stt/scheduler'

function job(id: string, isFinal: boolean, extra?: Partial<InferenceJob>): InferenceJob {
  return {
    utteranceId: id,
    pcm: new Int16Array(160),
    voicedSamples: 160,
    startMs: 0,
    endMs: isFinal ? 1000 : undefined,
    isFinal,
    ...extra
  }
}

/** run() を手動で解決できるようにする(推論中の割り込みを再現) */
function deferredRunner(): {
  run: (j: InferenceJob) => Promise<void>
  started: InferenceJob[]
  resolveNext: () => void
  rejectNext: (err: Error) => void
} {
  const started: InferenceJob[] = []
  const pending: Array<{ resolve: () => void; reject: (e: Error) => void }> = []
  return {
    started,
    run: (j) =>
      new Promise<void>((resolve, reject) => {
        started.push(j)
        pending.push({ resolve, reject })
      }),
    resolveNext: () => pending.shift()?.resolve(),
    rejectNext: (err) => pending.shift()?.reject(err)
  }
}

const flush = (): Promise<void> => new Promise((r) => setImmediate(r))

describe('S1-10: InferenceScheduler(final絶対保証+partial畳み込み)', () => {
  it('入力を同期で塞がず、同batchのfinalがpartialに優先し、dispatch前のdrainも待つ', async () => {
    const r = deferredRunner()
    const s = new InferenceScheduler(r.run, vi.fn())
    const complete = job('u0', true, { pcm: new Int16Array([11, 22, 33]) })
    s.offerPartial(job('u0', false))
    s.submitFinal(complete)
    expect(r.started).toHaveLength(0)
    let drained = false
    const terminal = s.drain().then(() => { drained = true })
    await Promise.resolve()
    expect(drained).toBe(false)
    await flush()
    expect(r.started).toEqual([complete])
    expect([...r.started[0].pcm]).toEqual([11, 22, 33])
    expect(drained).toBe(false)
    r.resolveNext()
    await terminal
    expect(drained).toBe(true)
    s.close()
  })

  it('同batchのpartialは最新だけ実行し、closeは未開始dispatchを取り消す', async () => {
    const r = deferredRunner()
    const s = new InferenceScheduler(r.run, vi.fn())
    s.offerPartial(job('u0', false, { voicedSamples: 100 }))
    s.offerPartial(job('u0', false, { voicedSamples: 200 }))
    await flush()
    expect(r.started.map(j => j.voicedSamples)).toEqual([200])
    r.resolveNext()
    await s.drain()
    s.submitFinal(job('u0', true))
    const terminal = s.drain()
    s.close()
    await terminal
    await flush()
    expect(r.started).toHaveLength(1)
  })

  it('推論実行中に投入されたfinalは失われず、現行完了後に実行される', async () => {
    const r = deferredRunner()
    const s = new InferenceScheduler(r.run, vi.fn())
    s.offerPartial(job('u0', false))
    await flush()
    expect(r.started).toHaveLength(1)

    s.submitFinal(job('u0', true))
    await flush()
    expect(r.started).toHaveLength(1) // まだ実行中

    r.resolveNext()
    await flush()
    expect(r.started).toHaveLength(2)
    expect(r.started[1].isFinal).toBe(true)
    r.resolveNext()
  })

  it('推論中に2つのfinalが積まれても連結されず、順序どおり別々に実行される(発話連結バグの根治)', async () => {
    const r = deferredRunner()
    const s = new InferenceScheduler(r.run, vi.fn())
    s.offerPartial(job('u0', false))
    await flush()

    // 推論ビジー中に発話2つが相次いで確定(旧実装はバッファ共有で1本に潰れた)
    s.submitFinal(job('u0', true, { startMs: 0, endMs: 1000 }))
    s.submitFinal(job('u1', true, { startMs: 1500, endMs: 2500 }))
    r.resolveNext()
    await flush()
    r.resolveNext()
    await flush()
    r.resolveNext()
    await flush()

    const finals = r.started.filter((j) => j.isFinal)
    expect(finals.map((j) => j.utteranceId)).toEqual(['u0', 'u1'])
    // 各finalが自分の時刻範囲を保持している(startMs上書き破壊がない)
    expect(finals[0].startMs).toBe(0)
    expect(finals[1].startMs).toBe(1500)
  })

  it('ビジー中のpartialは最新1件へ畳み込まれる', async () => {
    const r = deferredRunner()
    const s = new InferenceScheduler(r.run, vi.fn())
    s.offerPartial(job('u0', false, { voicedSamples: 100 }))
    await flush()
    s.offerPartial(job('u0', false, { voicedSamples: 200 }))
    s.offerPartial(job('u0', false, { voicedSamples: 300 }))
    r.resolveNext()
    await flush()
    r.resolveNext()
    await flush()

    expect(r.started).toHaveLength(2)
    expect(r.started[1].voicedSamples).toBe(300) // 最新のみ
  })

  it('finalは保留partialより優先され、同発話の保留partialは破棄される', async () => {
    const r = deferredRunner()
    const s = new InferenceScheduler(r.run, vi.fn())
    s.offerPartial(job('u0', false))
    await flush()
    s.offerPartial(job('u0', false, { voicedSamples: 999 }))
    s.submitFinal(job('u0', true))
    r.resolveNext()
    await flush()
    r.resolveNext()
    await flush()

    expect(r.started).toHaveLength(2)
    expect(r.started[1].isFinal).toBe(true) // 保留partialは実行されない
  })

  it('finalの推論失敗はonErrorへ通知され、後続ジョブは実行され続ける', async () => {
    const r = deferredRunner()
    const onError = vi.fn()
    const s = new InferenceScheduler(r.run, onError)
    s.submitFinal(job('u0', true))
    s.submitFinal(job('u1', true))
    await flush()
    r.rejectNext(new Error('server down'))
    await flush()
    r.resolveNext()
    await flush()

    expect(onError).toHaveBeenCalledTimes(1)
    expect(r.started.map((j) => j.utteranceId)).toEqual(['u0', 'u1'])
  })

  it('close()後は新規ジョブを開始しない', async () => {
    const r = deferredRunner()
    const s = new InferenceScheduler(r.run, vi.fn())
    s.submitFinal(job('u0', true))
    await flush()
    s.close()
    s.submitFinal(job('u1', true))
    r.resolveNext()
    await flush()

    expect(r.started).toHaveLength(1)
  })

  it('drain()は実行中partialと、その後ろに受理したfinalが完了するまで解決しない', async () => {
    const r = deferredRunner()
    const s = new InferenceScheduler(r.run, vi.fn())
    s.offerPartial(job('u0', false))
    await flush()
    s.submitFinal(job('u0', true))
    let drained = false
    const terminal = s.drain().then(() => { drained = true })

    r.resolveNext()
    await flush()
    expect(r.started.map((entry) => entry.isFinal)).toEqual([false, true])
    expect(drained).toBe(false)

    r.resolveNext()
    await terminal
    expect(drained).toBe(true)
  })
})
