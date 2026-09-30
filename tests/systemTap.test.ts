import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { PCM16_16K_MONO_FORMAT, PCM_FRAME_BYTES } from '@shared/pcm'
import { reframe, startSystemTap } from '../src/main/pipeline/capture/systemTap'

describe('S6-9: reframe(タップ出力の1600バイト境界再フレーム化)', () => {
  it('フレーム倍数ちょうどならcarryなしで分割する', () => {
    const { frames, carry } = reframe(Buffer.alloc(PCM_FRAME_BYTES * 3), Buffer.alloc(0))
    expect(frames).toHaveLength(3)
    expect(frames.every((f) => f.byteLength === PCM_FRAME_BYTES)).toBe(true)
    expect(carry.byteLength).toBe(0)
  })

  it('端数はcarryへ繰り越し、次回の先頭に連結される', () => {
    const first = Buffer.alloc(PCM_FRAME_BYTES + 100, 1)
    const r1 = reframe(first, Buffer.alloc(0))
    expect(r1.frames).toHaveLength(1)
    expect(r1.carry.byteLength).toBe(100)

    const second = Buffer.alloc(PCM_FRAME_BYTES - 100, 2)
    const r2 = reframe(second, r1.carry)
    expect(r2.frames).toHaveLength(1)
    expect(r2.carry.byteLength).toBe(0)
    // 繰り越し分(値1)がフレーム先頭に来る(サンプル境界がズレると全書き起こしが壊れる)
    expect(r2.frames[0][0]).toBe(1)
    expect(r2.frames[0][99]).toBe(1)
    expect(r2.frames[0][100]).toBe(2)
  })

  it('空入力・フレーム未満はすべてcarryに残る', () => {
    const r1 = reframe(Buffer.alloc(0), Buffer.alloc(0))
    expect(r1.frames).toHaveLength(0)

    const r2 = reframe(Buffer.alloc(10), Buffer.alloc(0))
    expect(r2.frames).toHaveLength(0)
    expect(r2.carry.byteLength).toBe(10)
  })

  it('巨大チャンクも正しく分割する', () => {
    const { frames, carry } = reframe(Buffer.alloc(PCM_FRAME_BYTES * 100 + 7), Buffer.alloc(0))
    expect(frames).toHaveLength(100)
    expect(carry.byteLength).toBe(7)
  })

  it('carryは元バッファのコピー(後続書き込みの影響を受けない)', () => {
    const src = Buffer.alloc(PCM_FRAME_BYTES + 4, 9)
    const { carry } = reframe(src, Buffer.alloc(0))
    src.fill(0)
    expect(carry[0]).toBe(9)
  })
})

describe('S6-9 タップ準備境界', () => {
  it('1回のstdout burstでも各frameへ別のaudio timeを付ける', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'system-tap-timeline-'))
    const helper = join(dir, 'audio-tap-fixture')
    writeFileSync(
      helper,
      `#!/usr/bin/env node\nprocess.stderr.write('${JSON.stringify({ ok: true, format: PCM16_16K_MONO_FORMAT })}\\n')\nprocess.stdout.write(Buffer.alloc(${PCM_FRAME_BYTES * 3}))\nsetInterval(() => {}, 1000)\n`
    )
    chmodSync(helper, 0o755)
    const timings: Array<{ sequence: number; audioTimeMs: number; discontinuity: boolean }> = []
    const tap = startSystemTap(helper, (_frame, timing) => timings.push(timing), () => {})
    await expect(tap.ready).resolves.toBe(true)
    expect(timings.map(({ sequence, discontinuity }) => ({ sequence, discontinuity }))).toEqual([
      { sequence: 0, discontinuity: true },
      { sequence: 1, discontinuity: false },
      { sequence: 2, discontinuity: false }
    ])
    expect(timings.map((value) => value.audioTimeMs - timings[0].audioTimeMs)).toEqual([0, 50, 100])
    tap.stop()
    rmSync(dir, { recursive: true, force: true })
  })

  it('L-A7(監査 2026-09-29): stop 後にパイプへ残った出力は受け取らない(止めた直後の再開へ前の区間の音声を入れない)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'system-tap-residue-'))
    const helper = join(dir, 'audio-tap-fixture')
    writeFileSync(
      helper,
      `#!/usr/bin/env node\nprocess.stderr.write('${JSON.stringify({ ok: true, format: PCM16_16K_MONO_FORMAT })}\\n')\nprocess.stdout.write(Buffer.alloc(${PCM_FRAME_BYTES}))\nprocess.on('SIGTERM', () => { process.stdout.write(Buffer.alloc(${PCM_FRAME_BYTES * 4})); setTimeout(() => process.exit(0), 50) })\nsetInterval(() => {}, 1000)\n`
    )
    chmodSync(helper, 0o755)
    let frames = 0
    const tap = startSystemTap(helper, () => { frames += 1 }, () => {})
    await expect(tap.ready).resolves.toBe(true)
    const beforeStop = frames
    tap.stop()
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(frames).toBe(beforeStop)
    rmSync(dir, { recursive: true, force: true })
  })

  it('L-A7(Astra 2026-09-30): 形式の通知より前に届いて保留した出力は、stop 後に通知が来ても受け取らない', async () => {
    // 旧 tap の stdout が形式確定前に届き保留 → stop → 旧 tap の stderr から正常な形式通知。
    // 通知処理が保留分を取込口へ直接流し、stdout 側の停止判定を迂回していた(合成で 旧4フレーム混入)
    const dir = mkdtempSync(join(tmpdir(), 'system-tap-pending-residue-'))
    const helper = join(dir, 'audio-tap-fixture')
    writeFileSync(
      helper,
      `#!/usr/bin/env node\nprocess.on('SIGTERM', () => { process.stderr.write('${JSON.stringify({ ok: true, format: PCM16_16K_MONO_FORMAT })}\\n'); setTimeout(() => process.exit(0), 50) })\nprocess.stdout.write(Buffer.alloc(${PCM_FRAME_BYTES * 4}), () => require('fs').writeFileSync(${JSON.stringify(join(dir, 'written'))}, ''))\nsetInterval(() => {}, 1000)\n`
    )
    chmodSync(helper, 0o755)
    let frames = 0
    const tap = startSystemTap(helper, () => { frames += 1 }, () => {})
    // helper の起動は負荷で数百 ms かかる。保留分を書き終えてから止める(先に止めると SIGTERM で即終了し再現しない)
    const deadline = Date.now() + 5_000
    while (!existsSync(join(dir, 'written')) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20))
    await new Promise((resolve) => setTimeout(resolve, 50))
    tap.stop()
    await new Promise((resolve) => setTimeout(resolve, 250))
    expect(frames).toBe(0)
    rmSync(dir, { recursive: true, force: true })
  })

  it('audio-tapの形式確定と最初の完全PCMフレームまでreadyを解決しない', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'system-tap-ready-'))
    const helper = join(dir, 'audio-tap-fixture')
    writeFileSync(
      helper,
      `#!/usr/bin/env node\nsetTimeout(() => process.stderr.write('${JSON.stringify({ ok: true, format: PCM16_16K_MONO_FORMAT })}\\n'), 30)\nsetTimeout(() => process.stdout.write(Buffer.alloc(${PCM_FRAME_BYTES})), 60)\nsetInterval(() => {}, 1000)\n`
    )
    chmodSync(helper, 0o755)
    const tap = startSystemTap(helper, () => {}, () => {})
    let settled = false
    void tap.ready.then(() => { settled = true })
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(settled).toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 35))
    expect(settled).toBe(false)
    await expect(tap.ready).resolves.toBe(true)
    tap.stop()
    rmSync(dir, { recursive: true, force: true })
  })

  it('ok:trueでもPCMが1フレームも届かなけれreadyにしない', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'system-tap-no-frame-'))
    const helper = join(dir, 'audio-tap-fixture')
    writeFileSync(
      helper,
      `#!/usr/bin/env node\nprocess.stderr.write('${JSON.stringify({ ok: true, format: PCM16_16K_MONO_FORMAT })}\\n')\nsetInterval(() => {}, 1000)\n`
    )
    chmodSync(helper, 0o755)
    const tap = startSystemTap(helper, () => {}, () => {})
    let settled = false
    void tap.ready.then(() => { settled = true })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(settled).toBe(false)
    tap.stop()
    rmSync(dir, { recursive: true, force: true })
  })

  it('CORE-4 T116: format不一致のready行では取込を開始しない', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'system-tap-format-'))
    const helper = join(dir, 'audio-tap-fixture')
    writeFileSync(
      helper,
      '#!/usr/bin/env node\nprocess.stderr.write(\'{"ok":true,"format":"pcm16-48k-mono"}\\n\')\nprocess.stdout.write(Buffer.alloc(1600))\nsetInterval(() => {}, 1000)\n'
    )
    chmodSync(helper, 0o755)
    const onFrame = vi.fn()
    const onError = vi.fn()
    const tap = startSystemTap(helper, onFrame, onError)

    await expect(tap.ready).resolves.toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(onFrame).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledWith(expect.stringContaining('pcm16-48k-mono'))

    tap.stop()
    rmSync(dir, { recursive: true, force: true })
  })
})
