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

/** Kokoro実装の公開生成境界。 */
export function createKokoroTts(cfg: KokoroTtsConfig = config.kokoro): KokoroTts {
  return new KokoroTts(cfg)
}

export { KokoroTts }
export type { KokoroTtsConfig }
