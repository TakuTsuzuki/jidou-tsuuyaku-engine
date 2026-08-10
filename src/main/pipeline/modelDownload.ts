import { closeSync, openSync, statSync } from 'node:fs'
import { mkdir, open, rename } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { LocalModelsProgress, LocalModelsStatus } from '@shared/types'
import { config } from '../config'
import { kokoroModelReady } from './tts/kokoro'

export interface LocalAssetItem {
  id: string
  label: string
  dest: string
  url: string
  bytes: number
}

export interface LocalAssetsConfig {
  dir: string
  items: readonly LocalAssetItem[]
}

interface StatusOptions {
  llamaServerBin?: string
  kokoroReady?: () => boolean
}

interface FetchOptions {
  assets?: LocalAssetsConfig
  fetchImpl?: typeof fetch
  now?: () => number
}

let inFlight: Promise<void> | null = null
let currentProgress: LocalModelsProgress | undefined

function hasExactSize(path: string, bytes: number): boolean {
  try {
    return statSync(path).isFile() && statSync(path).size === bytes
  } catch {
    return false
  }
}

function fileExists(path: string): boolean {
  try {
    const fd = openSync(path, 'r')
    closeSync(fd)
    return true
  } catch {
    return false
  }
}

/** S20-12: URL・保存先を除いたローカル資産状態だけをrendererへ返す。 */
export function localModelsStatus(
  assets: LocalAssetsConfig = config.localAssets,
  options: StatusOptions = {}
): LocalModelsStatus {
  const items = assets.items.map(({ id, label, dest, bytes }) => ({
    id,
    label,
    bytes,
    present: hasExactSize(join(assets.dir, dest), bytes)
  }))
  const qwenReady = items.find((item) => item.id === 'qwen3-gguf')?.present ?? false
  const usingDefaultAssets = assets === config.localAssets
  const requiredKokoroIds = usingDefaultAssets
    ? [
        'kokoro-model',
        'kokoro-vocab',
        ...Object.values(config.kokoro.voice).map((voice) => `kokoro-voice-${voice}`)
      ]
    : items.filter((item) => item.id.startsWith('kokoro-')).map((item) => item.id)
  const requiredKokoroReady =
    requiredKokoroIds.every((id) => items.find((item) => item.id === id)?.present) &&
    (!usingDefaultAssets || (options.kokoroReady ?? kokoroModelReady)())

  return {
    items,
    ready: qwenReady && requiredKokoroReady,
    fetching: inFlight !== null,
    progress: currentProgress,
    llamaServerPresent: fileExists(options.llamaServerBin ?? config.localLlm.serverBin),
    kokoroReady: requiredKokoroReady
  }
}

/**
 * S20-12: 不足・サイズ不一致資産を直列取得し、完成後だけ.partから本名へrenameする。
 * async宣言を付けずinFlightを直接返すことで、二重起動は同一Promiseへ合流する。
 */
export function fetchLocalModels(
  onProgress: (progress: LocalModelsProgress) => void,
  options: FetchOptions = {}
): Promise<void> {
  if (inFlight) return inFlight
  const assets = options.assets ?? config.localAssets
  const fetchImpl = options.fetchImpl ?? fetch
  const now = options.now ?? Date.now
  currentProgress = undefined
  inFlight = downloadAll(assets, fetchImpl, now, (progress) => {
    currentProgress = progress
    onProgress(progress)
  }).finally(() => {
    inFlight = null
  })
  return inFlight
}

async function downloadAll(
  assets: LocalAssetsConfig,
  fetchImpl: typeof fetch,
  now: () => number,
  onProgress: (progress: LocalModelsProgress) => void
): Promise<void> {
  await mkdir(assets.dir, { recursive: true })
  for (const item of assets.items) {
    const destination = join(assets.dir, item.dest)
    if (hasExactSize(destination, item.bytes)) continue
    await downloadOne(item, destination, fetchImpl, now, onProgress)
  }
}

async function downloadOne(
  item: LocalAssetItem,
  destination: string,
  fetchImpl: typeof fetch,
  now: () => number,
  onProgress: (progress: LocalModelsProgress) => void
): Promise<void> {
  const part = `${destination}.part`
  let receivedBytes = 0
  let handle: Awaited<ReturnType<typeof open>> | null = null
  try {
    await mkdir(dirname(destination), { recursive: true })
    const response = await fetchImpl(item.url, { redirect: 'follow' })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    if (!response.body) throw new Error('レスポンス本文がありません')

    handle = await open(part, 'w')
    const reader = response.body.getReader()
    let lastReportedAt = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      let offset = 0
      while (offset < value.byteLength) {
        const { bytesWritten } = await handle.write(
          value,
          offset,
          value.byteLength - offset
        )
        if (bytesWritten <= 0) throw new Error('ファイルへの書き込みが停止しました')
        offset += bytesWritten
      }
      receivedBytes += value.byteLength
      const at = now()
      if (lastReportedAt === 0 || at - lastReportedAt >= 500) {
        onProgress({ itemId: item.id, receivedBytes, totalBytes: item.bytes })
        lastReportedAt = at
      }
    }
    await handle.close()
    handle = null
    if (receivedBytes !== item.bytes) {
      throw new Error(`サイズ不一致: ${receivedBytes}/${item.bytes} bytes`)
    }
    await rename(part, destination)
    onProgress({ itemId: item.id, receivedBytes, totalBytes: item.bytes })
  } catch (error) {
    await handle?.close().catch(() => {})
    const failure = {
      itemId: item.id,
      error: error instanceof Error ? error.message : String(error)
    }
    onProgress(failure)
    throw failure
  }
}
