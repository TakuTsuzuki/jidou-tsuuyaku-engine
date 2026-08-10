import { describe, expect, it, vi } from 'vitest'

/**
 * S20-12: cloud経路のネイティブ依存隔離。
 * onnxruntime-node(ネイティブモジュール)はlocalモードでKokoroが実際に使われるまで
 * ロードされないこと。cloudモードの起動・TTS選択がネイティブモジュールのABI問題に
 * 巻き込まれない(=クラウド側の挙動を阻害しない)ことを機構で保証する。
 */
const nativeLoads = vi.hoisted(() => ({ onnxruntime: 0 }))

vi.mock('onnxruntime-node', () => {
  nativeLoads.onnxruntime += 1
  return { InferenceSession: { create: vi.fn() }, Tensor: vi.fn() }
})

describe('S20-12: onnxruntime-nodeの遅延ロード(cloud隔離)', () => {
  it('tts/indexのimportとcloudモードのTTS選択ではonnxruntimeをロードしない', async () => {
    const { createTts } = await import('../src/main/pipeline/tts')
    const tts = createTts('cloud')
    expect(tts.name).not.toBe('kokoro')
    expect(nativeLoads.onnxruntime).toBe(0)
  })

  it('simulエンジンのTTS選択(cloud)でもロードしない', async () => {
    await import('../src/main/pipeline/simul')
    expect(nativeLoads.onnxruntime).toBe(0)
  })

  it('LazyKokoroTtsは構築だけではロードせず、初回synthesizeで初めてロードする', async () => {
    const { LazyKokoroTts } = await import('../src/main/pipeline/tts/kokoro')
    const lazy = new LazyKokoroTts()
    lazy.cancel() // 未ロードでのcancelは安全(何もロードしない)
    expect(nativeLoads.onnxruntime).toBe(0)

    // モックort相手なので合成自体は失敗してよい。ロードが起きたことだけを確認する
    await lazy.synthesize('test').catch(() => {})
    expect(nativeLoads.onnxruntime).toBe(1)
  })
})
