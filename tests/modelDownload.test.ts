import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import type { LocalModelsProgress } from '../src/shared/types'
import { config } from '../src/main/config'
import {
  fetchLocalModels,
  localModelsStatus,
  type LocalAssetsConfig
} from '../src/main/pipeline/modelDownload'

function assets(dir: string): LocalAssetsConfig {
  return {
    dir,
    items: [
      { id: 'qwen3-gguf', label: 'Qwen', dest: 'qwen.gguf', url: 'https://example/qwen', bytes: 4 },
      {
        id: 'kokoro-model',
        label: 'Kokoro',
        dest: 'kokoro/model.onnx',
        url: 'https://example/kokoro',
        bytes: 3
      }
    ]
  }
}

function response(bytes: number[]): Response {
  return new Response(new Uint8Array(bytes), { status: 200 })
}

describe('S20-12 localModelsStatus', () => {
  it('サイズが完全一致するitemだけpresentにする', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'local-model-status-'))
    const cfg = assets(dir)
    await writeFile(join(dir, 'qwen.gguf'), new Uint8Array([1, 2, 3, 4]))
    await writeFile(join(dir, 'kokoro-model.onnx'), new Uint8Array([1, 2]))

    const status = localModelsStatus(cfg, { llamaServerBin: join(dir, 'llama-server') })

    expect(status.items.map((item) => [item.id, item.present])).toEqual([
      ['qwen3-gguf', true],
      ['kokoro-model', false]
    ])
    expect(status.ready).toBe(false)
    expect(status.llamaServerPresent).toBe(false)
    expect(JSON.stringify(status)).not.toMatch(/https?:\/\/|data\/models/)
  })

  it('config.kokoro.voiceの全言語(zh含む)と比較用voiceを取得対象へ反映する', () => {
    const ids = new Set(config.localAssets.items.map((item) => item.id))
    for (const voice of Object.values(config.kokoro.voice)) {
      expect(ids.has(`kokoro-voice-${voice}`)).toBe(true)
    }
    expect(ids.has('kokoro-voice-zf_xiaoxiao')).toBe(true)
    expect(ids.has('kokoro-voice-jm_kumo')).toBe(true)
    expect(ids.has('kokoro-voice-zm_yunjian')).toBe(true)
  })
})

describe('S20-12 fetchLocalModels', () => {
  it('直列で進捗通知し、.partを完成ファイルへrenameする', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'local-model-fetch-'))
    const cfg = assets(dir)
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response([1, 2, 3, 4]))
      .mockResolvedValueOnce(response([5, 6, 7]))
    const progress: LocalModelsProgress[] = []

    await fetchLocalModels((p) => progress.push(p), { assets: cfg, fetchImpl })

    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
      'https://example/qwen',
      'https://example/kokoro'
    ])
    expect(await readFile(join(dir, 'qwen.gguf'))).toEqual(Buffer.from([1, 2, 3, 4]))
    expect(await readFile(join(dir, 'kokoro/model.onnx'))).toEqual(Buffer.from([5, 6, 7]))
    await expect(stat(join(dir, 'qwen.gguf.part'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(progress).toContainEqual({ itemId: 'qwen3-gguf', receivedBytes: 4, totalBytes: 4 })
    expect(progress.at(-1)).toEqual({
      itemId: 'kokoro-model',
      receivedBytes: 3,
      totalBytes: 3
    })
  })

  it('進行中の二重fetchを同じPromiseへ合流する', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'local-model-join-'))
    const cfg: LocalAssetsConfig = {
      dir,
      items: [{ id: 'qwen3-gguf', label: 'Qwen', dest: 'qwen.gguf', url: 'https://example/qwen', bytes: 2 }]
    }
    let release!: (value: Response) => void
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(
      () => new Promise<Response>((resolve) => (release = resolve))
    )

    const first = fetchLocalModels(() => {}, { assets: cfg, fetchImpl })
    const second = fetchLocalModels(() => {}, { assets: cfg, fetchImpl })

    expect(second).toBe(first)
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1))
    release(response([1, 2]))
    await first
  })

  it('失敗時はitemId付きでrejectし、.partを残す', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'local-model-error-'))
    const cfg: LocalAssetsConfig = {
      dir,
      items: [{ id: 'qwen3-gguf', label: 'Qwen', dest: 'qwen.gguf', url: 'https://example/qwen', bytes: 4 }]
    }
    const progress: LocalModelsProgress[] = []

    await expect(
      fetchLocalModels((p) => progress.push(p), {
        assets: cfg,
        fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(response([1, 2]))
      })
    ).rejects.toMatchObject({ itemId: 'qwen3-gguf' })
    expect(await readFile(join(dir, 'qwen.gguf.part'))).toEqual(Buffer.from([1, 2]))
    expect(progress.at(-1)).toMatchObject({ itemId: 'qwen3-gguf', error: expect.any(String) })
  })
})
