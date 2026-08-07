/**
 * オーディオキャプチャ(docs/ARCHITECTURE.md §1)。
 * - 自分のマイク音声のキャプチャ(会議音声はmainのシステム出力タップが担当, R15)
 * AudioContext(16kHz)+AudioWorkletで PCM16 50msフレーム化し main へIPC転送する。
 */

import { SPEAK_MIX_BOOST } from '@shared/micRouting'

export interface AudioInputInfo {
  deviceId: string
  label: string
  isBlackhole: boolean
}

export async function listAudioInputs(): Promise<AudioInputInfo[]> {
  // labelを得るために一度権限を要求
  const probe = await navigator.mediaDevices.getUserMedia({ audio: true })
  probe.getTracks().forEach((t) => t.stop())
  const devices = await navigator.mediaDevices.enumerateDevices()
  return devices
    .filter((d) => d.kind === 'audioinput')
    .map((d) => ({
      deviceId: d.deviceId,
      label: d.label || d.deviceId,
      isBlackhole: /blackhole/i.test(d.label)
    }))
}

export interface CaptureHandle {
  /** S7-10: STTとミックスで共有する単一のマイクストリーム(多重getUserMedia禁止) */
  stream: MediaStream
  /** このストリームを開いたときのボイス処理設定(live遷移時の再オープン判定に使う) */
  voiceProcessing: boolean
  stop(): void
}

export async function startCapture(
  deviceId: string | null,
  onFrame: (pcm16: ArrayBuffer) => void,
  opts?: {
    /**
     * S7-6: 実マイク用のボイス処理(エコキャン/ノイズ抑制)。
     * スピーカーから出る相手音声の二重書き起こしを抑える。
     * 原音キャプチャが必要な用途では既定OFFのままにする
     */
    voiceProcessing?: boolean
  }
): Promise<CaptureHandle> {
  const vp = opts?.voiceProcessing ?? false
  const ctx = new AudioContext({ sampleRate: 16000 })
  // S7-13: 絶対パス指定はパッケージ版(file://読み込み)でFSルートを指して404になり、
  // キャプチャが無言で始まらない(devのviteサーバでは露見しない)。ページ相対で解決する
  // (documentガードはテスト環境=node向け。実rendererでは常にbaseURIを使う)
  const base = typeof document === 'undefined' ? 'file:///' : document.baseURI
  await ctx.audioWorklet.addModule(new URL('worklets/pcm16-capture.js', base).href)
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      echoCancellation: vp,
      noiseSuppression: vp,
      autoGainControl: vp
    }
  })
  const source = ctx.createMediaStreamSource(stream)
  const node = new AudioWorkletNode(ctx, 'pcm16-capture')
  node.port.onmessage = (e: MessageEvent<ArrayBuffer>) => onFrame(e.data)
  if (vp) {
    source.connect(node)
  } else {
    // S7-10: VPIO(AGC込み)を切った素のストリームはBT系マイクで約-40dBしかなく、
    // STTの発話検出閾値を下回って書き起こしが全滅する(実地)。ソフトブーストで補償する
    const boost = ctx.createGain()
    boost.gain.value = SPEAK_MIX_BOOST
    source.connect(boost).connect(node)
  }

  return {
    stream,
    voiceProcessing: vp,
    stop() {
      node.port.onmessage = null
      source.disconnect()
      stream.getTracks().forEach((t) => t.stop())
      void ctx.close()
    }
  }
}
