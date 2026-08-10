import type { AppStatus, LocalModelsStatus } from './types'

export interface LocalModelProgressView {
  totalPercent: number
  items: Array<{ id: string; label: string; percent: number }>
}

function percent(received: number, total: number): number {
  if (total <= 0) return 0
  return Math.max(0, Math.min(100, Math.round((received / total) * 100)))
}

/** S20-13: present済み資産と現在のストリーム進捗から表示割合を導出する。 */
export function deriveLocalModelsProgress(status: LocalModelsStatus): LocalModelProgressView {
  const current = status.progress
  let totalReceived = 0
  const totalBytes = status.items.reduce((sum, item) => sum + item.bytes, 0)
  const items = status.items.map((item) => {
    const received = item.present
      ? item.bytes
      : current?.itemId === item.id
        ? Math.min(current.receivedBytes ?? 0, item.bytes)
        : 0
    totalReceived += received
    return { id: item.id, label: item.label, percent: percent(received, item.bytes) }
  })
  return { totalPercent: percent(totalReceived, totalBytes), items }
}

export interface LocalDiagnosticsView {
  llamaServerPresent: boolean
  llamaModelPresent: boolean
  llamaHealth: boolean | null
  kokoroReady: boolean
  kokoroMissingCount: number
  usageLabel: string
}

/** S20-14: local/cloudの別と資産状態を混ぜず、診断表示だけを純粋に導出する。 */
export function deriveLocalDiagnostics(
  models: LocalModelsStatus,
  appStatus: AppStatus | null
): LocalDiagnosticsView {
  const local = appStatus?.processingMode === 'local'
  return {
    llamaServerPresent: models.llamaServerPresent,
    llamaModelPresent: models.items.find((item) => item.id === 'qwen3-gguf')?.present ?? false,
    llamaHealth: local ? (appStatus?.translatorReady ?? false) : null,
    kokoroReady: models.kokoroReady,
    kokoroMissingCount: models.items.filter(
      (item) => item.id.startsWith('kokoro-') && !item.present
    ).length,
    usageLabel: local ? '使用中(ローカル処理)' : '未使用(クラウド処理中)'
  }
}
