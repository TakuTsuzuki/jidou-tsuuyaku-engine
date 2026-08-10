import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { config } from '../../../config'
import type { TtsOptions, TtsProvider } from '../TtsProvider'
import type { KokoroTts, KokoroTtsConfig } from './KokoroTts'

/** S20-6: ONNX・vocab・configで選ばれた全言語voiceのローカル存在チェック。 */
export function kokoroModelReady(cfg: KokoroTtsConfig = config.kokoro): boolean {
  return (
    existsSync(cfg.modelPath) &&
    existsSync(cfg.vocabPath) &&
    Object.values(cfg.voice).every((voice) => existsSync(join(cfg.voicesDir, `${voice}.bin`)))
  )
}

/**
 * 実装本体の遅延ロード境界(S20-16)。KokoroTts.tsはonnxruntime-node(ネイティブモジュール)を
 * importするため、ここを静的importにするとcloudモードでも起動時にロードされてしまう。
 * localモードで実際に合成するまでロードを遅らせ、cloud経路をネイティブ依存から隔離する。
 *
 * 既定configは共有シングルトン(発話ごとのONNXセッション再生成=325MBモデル再ロードを防ぐ。
 * 逐次/liveはフェーズ排他なのでcancel()の世代共有は安全)。テスト用のcfg差し替え時のみ新規生成。
 */
let shared: KokoroTts | null = null

async function loadKokoro(cfg: KokoroTtsConfig): Promise<KokoroTts> {
  const { KokoroTts } = await import('./KokoroTts')
  if (cfg !== config.kokoro) return new KokoroTts(cfg)
  if (!shared) shared = new KokoroTts(cfg)
  return shared
}

/** S20-16: 同期構築できる遅延プロキシ。初回synthesize/prewarmで実装本体をロードする。 */
export class LazyKokoroTts implements TtsProvider {
  // 実装本体(KokoroTts.name)と同一(呼び出し側のTTS種別判定を壊さない)
  readonly name = 'kokoro'
  private loading: Promise<KokoroTts> | null = null

  constructor(private readonly cfg: KokoroTtsConfig = config.kokoro) {}

  private load(): Promise<KokoroTts> {
    return (this.loading ??= loadKokoro(this.cfg))
  }

  async synthesize(text: string, opts?: TtsOptions): Promise<Buffer> {
    return (await this.load()).synthesize(text, opts)
  }

  cancel(): void {
    // 未ロード=未合成なのでcancel対象なし。ロード中はロード完了後に伝える
    if (this.loading) void this.loading.then((tts) => tts.cancel())
  }

  async prewarm(): Promise<void> {
    await (await this.load()).prewarm()
  }
}

export function createKokoroTts(cfg: KokoroTtsConfig = config.kokoro): LazyKokoroTts {
  return new LazyKokoroTts(cfg)
}

/** S20-6: localモード実効時にONNXセッション・vocab・G2P辞書を先行ロードする(コールドスタート対策) */
export async function warmUpKokoro(): Promise<void> {
  if (kokoroModelReady()) await createKokoroTts().prewarm()
}

export type { KokoroTts, KokoroTtsConfig }
