/**
 * S1-11: 適応VAD純関数(Audio Engine v4)。
 *
 * 旧実装は固定閾値(int16 RMS 500)で、閾値未満のフレームは発話バッファに一切積まれず、
 * 会議アプリの音量が低い・VPIOがシステム出力をダッキングしている(自分の発話中)と
 * 相手の発話が丸ごと無音扱いになった。ノイズフロアEMAへの追従+ヒステリシスに置き換える。
 *
 * - 発話開始: rms > clamp(noiseFloor × enterFloorRatio, absMinRms, absMaxRms)
 *   (absMaxRmsを旧固定値500にすることで「旧実装より拾えなくなる」退行を構造的に防ぐ)
 * - 発話継続: rms >= 開始閾値 × (exitFloorRatio / enterFloorRatio)(ヒステリシス)
 * - 発話終了: 継続閾値未満が hangoverMs 続いたら edge='end'
 * - noiseFloor は非有声フレームのみEMA更新(発話で閾値が吊り上がらない)
 */
export interface VadConfig {
  /** 発話開始時に遡って発話バッファへ含める長さ(語頭欠け防止) */
  preRollMs: number
  /** この長さの無音で発話終了(旧endpointSilenceMs) */
  hangoverMs: number
  /** 発話開始 = ノイズフロア×この比 */
  enterFloorRatio: number
  /** 発話継続 = ノイズフロア×この比(enterより小さくヒステリシスを作る) */
  exitFloorRatio: number
  /** 開始閾値の下限(int16 RMS。呼吸音等での誤起動防止) */
  absMinRms: number
  /** 開始閾値の上限(int16 RMS。旧固定閾値=500。これ以上は要求しない) */
  absMaxRms: number
  /** ノイズフロアEMA係数(非有声フレームのみ更新) */
  noiseFloorAlpha: number
}

export interface VadState {
  inSpeech: boolean
  noiseFloor: number
  /** 発話中の連続無音時間(発話終了・ソフト分割の判定に使う) */
  silenceMs: number
}

export interface VadResult {
  state: VadState
  /** 'start'=このフレームで発話開始(プリロール遡り点) / 'end'=発話終了 */
  edge: 'start' | 'end' | null
  /** このフレームが有声か(voicedSamples計数・ノイズフロア更新可否) */
  voiced: boolean
}

export function initialVadState(cfg: VadConfig): VadState {
  // 初期フロアは「開始閾値がちょうどabsMinRmsになる」値。静かな環境の小音量発話を
  // 起動直後から拾え、騒がしい環境ではEMAが即座にフロアを引き上げる
  return { inSpeech: false, noiseFloor: cfg.absMinRms / cfg.enterFloorRatio, silenceMs: 0 }
}

export function enterThresholdRms(s: VadState, cfg: VadConfig): number {
  return clamp(s.noiseFloor * cfg.enterFloorRatio, cfg.absMinRms, cfg.absMaxRms)
}

export function updateVad(
  s: VadState,
  frameRms: number,
  frameMs: number,
  cfg: VadConfig
): VadResult {
  const enterTh = enterThresholdRms(s, cfg)
  const exitTh = enterTh * (cfg.exitFloorRatio / cfg.enterFloorRatio)

  if (!s.inSpeech) {
    if (frameRms > enterTh) {
      return { state: { ...s, inSpeech: true, silenceMs: 0 }, edge: 'start', voiced: true }
    }
    return {
      state: { ...s, noiseFloor: ema(s.noiseFloor, frameRms, cfg.noiseFloorAlpha) },
      edge: null,
      voiced: false
    }
  }

  if (frameRms >= exitTh) {
    return { state: { ...s, silenceMs: 0 }, edge: null, voiced: true }
  }

  const silenceMs = s.silenceMs + frameMs
  const noiseFloor = ema(s.noiseFloor, frameRms, cfg.noiseFloorAlpha)
  if (silenceMs >= cfg.hangoverMs) {
    return {
      state: { inSpeech: false, noiseFloor, silenceMs: 0 },
      edge: 'end',
      voiced: false
    }
  }
  return { state: { ...s, noiseFloor, silenceMs }, edge: null, voiced: false }
}

function ema(current: number, sample: number, alpha: number): number {
  return current * (1 - alpha) + sample * alpha
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v))
}
