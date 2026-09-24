import { localProcessing } from '../src/shared/processingState'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  WHISPER_MODEL_SHA256,
  WHISPER_MODEL_SIZE_BYTES,
  publishVerifiedWhisperModel,
  WhisperModelManager,
  resolveWhisperModelPath,
  type WhisperModelDownloadState
} from '../experimental/whisper/WhisperModelManager'
import { startRecordingCore } from '../src/main/audio/startRecordingCore'
import type { AppStatus } from '../src/shared/types'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'jido-whisper-model-'))
  roots.push(root)
  return root
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function response(bytes: Uint8Array, status = 200): Response {
  return new Response(Uint8Array.from(bytes), {
    status,
    headers: status === 206 ? { 'content-range': `bytes 4-${bytes.length + 3}/${bytes.length + 4}` } : {}
  })
}

async function settle(manager: WhisperModelManager): Promise<WhisperModelDownloadState> {
  await manager.waitForSettled()
  return manager.snapshot()
}

describe('OD-4 whisper model background download', () => {
  it('S32-5 does no download or model verification before demand', async () => {
    const fetcher = vi.fn(), onState = vi.fn(), onReady = vi.fn()
    const modelPath = resolveWhisperModelPath(tempRoot())
    const manager = new WhisperModelManager({ modelPath, fetcher, onState, onReady })
    await manager.waitForSettled()
    expect(manager.snapshot()).toEqual({ kind: 'idle' })
    expect(fetcher).not.toHaveBeenCalled()
    expect(onState).not.toHaveBeenCalled()
    expect(onReady).not.toHaveBeenCalled()
    expect(existsSync(modelPath)).toBe(false)
  })

  it('stores the mutable model below userData rather than signed app Resources', () => {
    expect(resolveWhisperModelPath('/Users/example/Library/Application Support/App')).toBe(
      '/Users/example/Library/Application Support/App/models/ggml-large-v3-turbo.bin'
    )
  })

  it('S32-5 downloads selected large model even when a legacy base model is present', async () => {
    const root = tempRoot()
    mkdirSync(join(root, 'models'), { recursive: true })
    const legacyPath = join(root, 'models', 'ggml-base.bin')
    writeFileSync(legacyPath, 'legacy-base-model')
    const bytes = Buffer.from('large-model-fixture')
    const fetcher = vi.fn(async (_url: string, _init?: RequestInit) => response(bytes))
    const manager = new WhisperModelManager({
      modelPath: resolveWhisperModelPath(root), sha256: sha256(bytes), fetcher
    })
    manager.startInBackground()
    expect(await settle(manager)).toEqual({ kind: 'ready' })
    expect(fetcher.mock.calls[0][0]).toBe(
      'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo.bin'
    )
    expect(readFileSync(join(root, 'models', 'ggml-large-v3-turbo.bin'))).toEqual(bytes)
    expect(readFileSync(legacyPath, 'utf8')).toBe('legacy-base-model')
    expect(WHISPER_MODEL_SHA256).toBe('1fc70f774d38eb169993ac391eea357ef47c88757ef72ee5943879b7e8e2bc69')
    expect(WHISPER_MODEL_SIZE_BYTES).toBe(1_624_555_275)
  })

  it('returns immediately, downloads in background, verifies checksum, and atomically publishes', async () => {
    const root = tempRoot()
    const modelPath = resolveWhisperModelPath(root)
    const bytes = new TextEncoder().encode('verified-whisper-model')
    const states: WhisperModelDownloadState[] = []
    let release!: () => void
    const blocked = new Promise<void>((resolve) => { release = resolve })
    const fetcher = vi.fn(async () => {
      await blocked
      return response(bytes)
    })
    const onReady = vi.fn()
    const manager = new WhisperModelManager({
      modelPath,
      url: 'https://models.invalid/whisper.bin',
      sha256: sha256(bytes),
      fetcher,
      onState: (state) => states.push(state),
      onReady
    })

    manager.startInBackground()
    expect(manager.snapshot().kind).toBe('downloading')
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(existsSync(modelPath)).toBe(false)

    release()
    expect((await settle(manager)).kind).toBe('ready')
    expect(readFileSync(modelPath)).toEqual(Buffer.from(bytes))
    expect(existsSync(`${modelPath}.part`)).toBe(false)
    expect(states.map((state) => state.kind)).toEqual(['downloading', 'ready'])
    expect(onReady).toHaveBeenCalledTimes(1)
  })

  it('does not fetch when an existing model matches the pinned checksum', async () => {
    const root = tempRoot()
    const modelPath = resolveWhisperModelPath(root)
    const bytes = Buffer.from('already-present')
    mkdirSync(join(root, 'models'), { recursive: true })
    writeFileSync(modelPath, bytes)
    const fetcher = vi.fn()
    const manager = new WhisperModelManager({
      modelPath,
      url: 'https://models.invalid/whisper.bin',
      sha256: sha256(bytes),
      fetcher
    })

    manager.startInBackground()
    expect((await settle(manager)).kind).toBe('ready')
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('resumes a partial download with Range and appends a 206 response', async () => {
    const root = tempRoot()
    const modelPath = resolveWhisperModelPath(root)
    const bytes = Buffer.from('abcdefghij')
    mkdirSync(join(root, 'models'), { recursive: true })
    writeFileSync(`${modelPath}.part`, bytes.subarray(0, 4))
    const fetcher = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(new Headers(init?.headers).get('range')).toBe('bytes=4-')
      expect(init?.redirect).toBe('follow')
      return response(bytes.subarray(4), 206)
    })
    const manager = new WhisperModelManager({
      modelPath,
      url: 'https://models.invalid/whisper.bin',
      sha256: sha256(bytes),
      fetcher
    })

    manager.startInBackground()
    expect((await settle(manager)).kind).toBe('ready')
    expect(readFileSync(modelPath)).toEqual(bytes)
  })

  it('restarts safely when a server ignores Range and returns 200', async () => {
    const root = tempRoot()
    const modelPath = resolveWhisperModelPath(root)
    const bytes = Buffer.from('replacement')
    mkdirSync(join(root, 'models'), { recursive: true })
    writeFileSync(`${modelPath}.part`, 'stale')
    const fetcher = vi.fn(async () => response(bytes, 200))
    const manager = new WhisperModelManager({
      modelPath,
      url: 'https://models.invalid/whisper.bin',
      sha256: sha256(bytes),
      fetcher
    })

    manager.startInBackground()
    expect((await settle(manager)).kind).toBe('ready')
    expect(readFileSync(modelPath)).toEqual(bytes)
  })

  it('fails closed on checksum mismatch and succeeds on explicit retry', async () => {
    const root = tempRoot()
    const modelPath = resolveWhisperModelPath(root)
    const valid = Buffer.from('valid')
    const fetcher = vi.fn(async (_url: string, init?: RequestInit) => {
      if (fetcher.mock.calls.length === 1) return response(Buffer.from('corrupt'))
      expect(new Headers(init?.headers).get('range')).toBeNull()
      return response(valid)
    })
    const manager = new WhisperModelManager({
      modelPath,
      url: 'https://models.invalid/whisper.bin',
      sha256: sha256(valid),
      fetcher
    })

    manager.startInBackground()
    expect(await settle(manager)).toMatchObject({ kind: 'failed', reason: 'checksum_mismatch' })
    expect(existsSync(modelPath)).toBe(false)
    expect(existsSync(`${modelPath}.part`)).toBe(false)

    manager.retryInBackground()
    expect((await settle(manager)).kind).toBe('ready')
    expect(readFileSync(modelPath)).toEqual(valid)
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('durably publishes in file-fsync, rename, parent-directory-fsync order', async () => {
    const root = tempRoot()
    const modelPath = resolveWhisperModelPath(root)
    const partPath = `${modelPath}.part`
    mkdirSync(join(root, 'models'), { recursive: true })
    writeFileSync(partPath, 'verified')
    const order: string[] = []

    await publishVerifiedWhisperModel(partPath, modelPath, {
      syncFile: async () => { order.push('file:fsync') },
      rename: async (from, to) => {
        order.push('rename')
        const { rename } = await import('node:fs/promises')
        await rename(from, to)
      },
      syncDirectory: async () => { order.push('directory:fsync') }
    })

    expect(order).toEqual(['file:fsync', 'rename', 'directory:fsync'])
    expect(existsSync(partPath)).toBe(false)
    expect(readFileSync(modelPath, 'utf8')).toBe('verified')
  })

  it('is single-flight while launch and manual retry race', async () => {
    const root = tempRoot()
    const modelPath = resolveWhisperModelPath(root)
    const bytes = Buffer.from('single-flight')
    let release!: () => void
    const blocked = new Promise<void>((resolve) => { release = resolve })
    const fetcher = vi.fn(async () => {
      await blocked
      return response(bytes)
    })
    const manager = new WhisperModelManager({
      modelPath,
      url: 'https://models.invalid/whisper.bin',
      sha256: sha256(bytes),
      fetcher
    })

    manager.startInBackground()
    manager.startInBackground()
    manager.retryInBackground()
    expect(fetcher).toHaveBeenCalledTimes(1)
    release()
    expect((await settle(manager)).kind).toBe('ready')
  })

  it.each([403, 404, 500])('fails closed on HTTP %s without publishing a target', async (status) => {
    const root = tempRoot()
    const modelPath = resolveWhisperModelPath(root)
    const manager = new WhisperModelManager({
      modelPath,
      url: 'https://models.invalid/whisper.bin',
      sha256: sha256(Buffer.from('expected')),
      fetcher: async () => new Response('error', { status })
    })

    manager.startInBackground()
    expect(await settle(manager)).toMatchObject({ kind: 'failed', reason: 'http_error' })
    expect(existsSync(modelPath)).toBe(false)
  })

  it('keeps partial bytes after an interrupted body so the next attempt can resume', async () => {
    const root = tempRoot()
    const modelPath = resolveWhisperModelPath(root)
    const partial = Buffer.from('partial')
    let sent = false
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (!sent) {
          sent = true
          controller.enqueue(partial)
          return
        }
        controller.error(new Error('connection_reset'))
      }
    })
    const manager = new WhisperModelManager({
      modelPath,
      url: 'https://models.invalid/whisper.bin',
      sha256: sha256(Buffer.from('complete')),
      fetcher: async () => new Response(body, { status: 200 })
    })

    manager.startInBackground()
    expect(await settle(manager)).toMatchObject({ kind: 'failed', reason: 'download_interrupted' })
    expect(readFileSync(`${modelPath}.part`)).toEqual(partial)
    expect(existsSync(modelPath)).toBe(false)
  })

  it('re-downloads an existing corrupt target instead of treating presence as ready', async () => {
    const root = tempRoot()
    const modelPath = resolveWhisperModelPath(root)
    mkdirSync(join(root, 'models'), { recursive: true })
    writeFileSync(modelPath, 'corrupt-existing-target')
    const valid = Buffer.from('valid-replacement')
    const fetcher = vi.fn(async () => response(valid))
    const manager = new WhisperModelManager({
      modelPath,
      url: 'https://models.invalid/whisper.bin',
      sha256: sha256(valid),
      fetcher
    })

    manager.startInBackground()
    expect((await settle(manager)).kind).toBe('ready')
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(readFileSync(modelPath)).toEqual(valid)
  })

  it('does not add model download to the three Start gates while download is blocked', async () => {
    const root = tempRoot()
    const bytes = Buffer.from('eventual-model')
    let release!: () => void
    const blocked = new Promise<void>((resolve) => { release = resolve })
    const manager = new WhisperModelManager({
      modelPath: resolveWhisperModelPath(root),
      url: 'https://models.invalid/whisper.bin',
      sha256: sha256(bytes),
      fetcher: async () => {
        await blocked
        return response(bytes)
      }
    })
    manager.startInBackground()
    const order: string[] = []
    let current: AppStatus = {
      listening: false,
      sttEngine: '-',
      sttReady: false,
      translatorReady: false,
      processingState: localProcessing({ kind: 'checking' })
    }

    const started = await startRecordingCore(
      { systemAudioPermission: 'required', tapReadyTimeoutMs: 10_000 },
      {
        currentStatus: () => current,
        ensurePermission: async () => { order.push('permission'); return true },
        prepareMeeting: () => order.push('meeting'),
        startListen: async () => {
          order.push('journal')
          current = { ...current, listening: true }
          return current
        },
        startTap: async () => { order.push('tap'); return { ok: true, changed: true } },
        announceTapFailure: vi.fn(),
        rollback: async () => current
      }
    )

    expect(started.listening).toBe(true)
    expect(manager.snapshot().kind).toBe('downloading')
    expect(order).toEqual(['permission', 'meeting', 'journal', 'tap'])
    release()
    await settle(manager)
  })

  it('notifies the runtime exactly once so an active recording can join STT after download', async () => {
    const root = tempRoot()
    const modelPath = resolveWhisperModelPath(root)
    const bytes = Buffer.from('join-stt')
    let listening = true
    const retryStt = vi.fn(async () => undefined)
    const manager = new WhisperModelManager({
      modelPath,
      url: 'https://models.invalid/whisper.bin',
      sha256: sha256(bytes),
      fetcher: async () => response(bytes),
      onReady: () => {
        if (listening) void retryStt()
      }
    })

    manager.startInBackground()
    await settle(manager)
    expect(retryStt).toHaveBeenCalledTimes(1)
    manager.startInBackground()
    await settle(manager)
    expect(retryStt).toHaveBeenCalledTimes(1)
    listening = false
  })
})
