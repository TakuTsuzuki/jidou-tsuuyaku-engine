import { createHash } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, statSync } from 'node:fs'
import { open, rename, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type {
  WhisperModelDownloadState,
  WhisperModelFailureReason
} from '@shared/whisperModelStatus'

export type { WhisperModelDownloadState } from '@shared/whisperModelStatus'

export const WHISPER_MODEL_FILENAME = 'ggml-large-v3-turbo.bin'
export const WHISPER_MODEL_URL =
  'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo.bin'
export const WHISPER_MODEL_SHA256 =
  '1fc70f774d38eb169993ac391eea357ef47c88757ef72ee5943879b7e8e2bc69'
export const WHISPER_MODEL_SIZE_BYTES = 1_624_555_275

export function resolveWhisperModelPath(userData: string): string {
  return join(userData, 'models', WHISPER_MODEL_FILENAME)
}

export interface WhisperModelDurability {
  syncFile(path: string): Promise<void>
  rename(from: string, to: string): Promise<void>
  syncDirectory(path: string): Promise<void>
}

const defaultDurability: WhisperModelDurability = {
  async syncFile(path) {
    const handle = await open(path, 'r')
    try {
      await handle.sync()
    } finally {
      await handle.close()
    }
  },
  rename,
  async syncDirectory(path) {
    const handle = await open(path, 'r')
    try {
      await handle.sync()
    } finally {
      await handle.close()
    }
  }
}

export async function publishVerifiedWhisperModel(
  partPath: string,
  modelPath: string,
  durability: WhisperModelDurability = defaultDurability
): Promise<void> {
  const parent = dirname(modelPath)
  if (dirname(partPath) !== parent) throw new Error('whisper_atomic_publish_requires_same_directory')
  await durability.syncFile(partPath)
  await durability.rename(partPath, modelPath)
  await durability.syncDirectory(parent)
}

type ModelFetch = (url: string, init?: RequestInit) => Promise<Response>

interface WhisperModelManagerOptions {
  readonly modelPath: string
  readonly url?: string
  readonly sha256?: string
  readonly fetcher?: ModelFetch
  readonly onState?: (state: WhisperModelDownloadState) => void
  readonly onReady?: () => void
  readonly durability?: WhisperModelDurability
}

class WhisperModelDownloadError extends Error {
  constructor(readonly reason: WhisperModelFailureReason, message: string) {
    super(message)
  }
}

async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

async function removeIfPresent(path: string): Promise<void> {
  await unlink(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
  })
}

/**
 * OD-4 owner. The manager only owns model bytes and state; recording never awaits it.
 * A single in-flight promise covers launch and explicit retry.
 */
export class WhisperModelManager {
  private state: WhisperModelDownloadState = { kind: 'idle' }
  private flight: Promise<void> | null = null
  private readyNotified = false
  private readonly modelPath: string
  private readonly partPath: string
  private readonly url: string
  private readonly expectedSha256: string
  private readonly fetcher: ModelFetch
  private readonly onState?: (state: WhisperModelDownloadState) => void
  private readonly onReady?: () => void
  private readonly durability: WhisperModelDurability

  constructor(options: WhisperModelManagerOptions) {
    this.modelPath = options.modelPath
    this.partPath = `${options.modelPath}.part`
    this.url = options.url ?? WHISPER_MODEL_URL
    this.expectedSha256 = options.sha256 ?? WHISPER_MODEL_SHA256
    this.fetcher = options.fetcher ?? globalThis.fetch
    this.onState = options.onState
    this.onReady = options.onReady
    this.durability = options.durability ?? defaultDurability
  }

  snapshot(): WhisperModelDownloadState {
    return this.state
  }

  startInBackground(): void {
    if (this.flight || this.state.kind === 'ready') return
    this.beginFlight()
  }

  retryInBackground(): void {
    if (this.flight || this.state.kind === 'ready') return
    this.beginFlight()
  }

  async waitForSettled(): Promise<void> {
    await this.flight
  }

  private beginFlight(): void {
    mkdirSync(dirname(this.modelPath), { recursive: true })
    const resumedBytes = existsSync(this.partPath) ? statSync(this.partPath).size : 0
    this.publish({ kind: 'downloading', resumedBytes })
    const current = this.run(resumedBytes).finally(() => {
      if (this.flight === current) this.flight = null
    })
    this.flight = current
  }

  private publish(state: WhisperModelDownloadState): void {
    this.state = state
    this.onState?.(state)
    if (state.kind === 'ready' && !this.readyNotified) {
      this.readyNotified = true
      this.onReady?.()
    }
  }

  private async run(initialPartBytes: number): Promise<void> {
    try {
      if (existsSync(this.modelPath)) {
        if ((await sha256File(this.modelPath)) === this.expectedSha256) {
          this.publish({ kind: 'ready' })
          return
        }
        await removeIfPresent(this.modelPath)
      }

      let resumedBytes = initialPartBytes
      const headers = new Headers()
      if (resumedBytes > 0) headers.set('range', `bytes=${resumedBytes}-`)
      let response: Response
      try {
        response = await this.fetcher(this.url, { headers, redirect: 'follow' })
      } catch (error) {
        throw new WhisperModelDownloadError(
          'download_interrupted',
          `whisper_model_fetch_failed:${(error as Error).message}`
        )
      }
      if (response.status !== 200 && response.status !== 206) {
        throw new WhisperModelDownloadError('http_error', `whisper_model_http_${response.status}`)
      }
      if (!response.body) {
        throw new WhisperModelDownloadError('download_interrupted', 'whisper_model_empty_body')
      }
      const append = response.status === 206 && resumedBytes > 0
      if (!append) resumedBytes = 0
      const handle = await open(this.partPath, append ? 'a' : 'w')
      try {
        const reader = response.body.getReader()
        while (true) {
          const next = await reader.read()
          if (next.done) break
          await handle.write(next.value)
        }
      } catch (error) {
        throw new WhisperModelDownloadError(
          'download_interrupted',
          `whisper_model_stream_failed:${(error as Error).message}`
        )
      } finally {
        await handle.close()
      }

      if ((await sha256File(this.partPath)) !== this.expectedSha256) {
        await removeIfPresent(this.partPath)
        throw new WhisperModelDownloadError('checksum_mismatch', 'whisper_model_checksum_mismatch')
      }
      await publishVerifiedWhisperModel(this.partPath, this.modelPath, this.durability)
      this.publish({ kind: 'ready' })
    } catch (error) {
      const reason =
        error instanceof WhisperModelDownloadError ? error.reason : ('io_error' as const)
      this.publish({ kind: 'failed', reason })
    }
  }
}
