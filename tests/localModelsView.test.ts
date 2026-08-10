import { describe, expect, it } from 'vitest'
import { deriveLocalDiagnostics, deriveLocalModelsProgress } from '../src/shared/localModels'
import type { AppStatus, LocalModelsStatus } from '../src/shared/types'

const models: LocalModelsStatus = {
  items: [
    { id: 'qwen3-gguf', label: 'Qwen', bytes: 100, present: true },
    { id: 'kokoro-model', label: 'Kokoro本体', bytes: 100, present: false },
    { id: 'kokoro-vocab', label: 'Kokoro語彙', bytes: 50, present: false }
  ],
  ready: false,
  fetching: true,
  progress: { itemId: 'kokoro-model', receivedBytes: 25, totalBytes: 100 },
  llamaServerPresent: true,
  kokoroReady: false
}

describe('S20-13 モデル取得表示状態', () => {
  it('完了itemと現在itemからファイル別・合計割合を導出する', () => {
    const view = deriveLocalModelsProgress(models)
    expect(view.totalPercent).toBe(50)
    expect(view.items.map((item) => [item.id, item.percent])).toEqual([
      ['qwen3-gguf', 100],
      ['kokoro-model', 25],
      ['kokoro-vocab', 0]
    ])
  })
})

describe('S20-14 ローカル診断表示状態', () => {
  it('local実効中だけAppStatusをllama healthとして表示する', () => {
    const app: AppStatus = {
      listening: false,
      sttEngine: '-',
      sttReady: false,
      translatorReady: true,
      processingMode: 'local'
    }
    expect(deriveLocalDiagnostics(models, app)).toMatchObject({
      llamaServerPresent: true,
      llamaModelPresent: true,
      llamaHealth: true,
      kokoroReady: false,
      kokoroMissingCount: 2,
      usageLabel: '使用中(ローカル処理)'
    })
  })

  it('cloud中は資産状態を維持しhealthを未使用扱いにする', () => {
    const app: AppStatus = {
      listening: false,
      sttEngine: '-',
      sttReady: false,
      translatorReady: true,
      processingMode: 'cloud'
    }
    expect(deriveLocalDiagnostics(models, app)).toMatchObject({
      llamaServerPresent: true,
      llamaModelPresent: true,
      llamaHealth: null,
      usageLabel: '未使用(クラウド処理中)'
    })
  })
})
