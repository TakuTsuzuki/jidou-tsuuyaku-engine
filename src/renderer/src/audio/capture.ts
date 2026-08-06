/**
 * オーディオキャプチャ(docs/ARCHITECTURE.md §1)。
 * - 自分のマイク音声のキャプチャ(会議音声はmainのシステム出力タップが担当, R15)
 * AudioContext(16kHz)+AudioWorkletで PCM16 50msフレーム化し main へIPC転送する。
 */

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
  await ctx.audioWorklet.addModule('/worklets/pcm16-capture.js')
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
  source.connect(node)

  return {
    stop() {
      node.port.onmessage = null
      source.disconnect()
      stream.getTracks().forEach((t) => t.stop())
      void ctx.close()
    }
  }
}
