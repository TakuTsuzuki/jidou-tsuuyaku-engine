import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { config } from '../../../config'
import { KokoroTts, type KokoroTtsConfig } from './KokoroTts'

/** S20-6: ONNX・vocab・configで選ばれた全言語voiceのローカル存在チェック。 */
export function kokoroModelReady(cfg: KokoroTtsConfig = config.kokoro): boolean {
  return (
    existsSync(cfg.modelPath) &&
    existsSync(cfg.vocabPath) &&
    Object.values(cfg.voice).every((voice) => existsSync(join(cfg.voicesDir, `${voice}.bin`)))
  )
}

/**
 * Kokoro実装の公開生成境界。既定configは共有シングルトン
 * (発話ごとのONNXセッション再生成=325MBモデル再ロードを防ぐ。逐次/liveはフェーズ排他なので
 * cancel()の世代共有は安全)。テスト用のcfg差し替え時のみ新規生成。
 */
let shared: KokoroTts | null = null

export function createKokoroTts(cfg: KokoroTtsConfig = config.kokoro): KokoroTts {
  if (cfg !== config.kokoro) return new KokoroTts(cfg)
  if (!shared) shared = new KokoroTts(cfg)
  return shared
}

/** S20-6: localモード実効時にONNXセッション・vocab・G2P辞書を先行ロードする(コールドスタート対策) */
export function warmUpKokoro(): void {
  if (kokoroModelReady()) createKokoroTts().prewarm()
}

export { KokoroTts }
export type { KokoroTtsConfig }
