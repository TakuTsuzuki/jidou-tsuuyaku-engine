import { isVirtualMicName } from '@shared/virtualMic'
import { virtualMicCandidates } from './virtualMicPrefs'

/**
 * オーディオキャプチャ(docs/ARCHITECTURE.md §1 / DESIGN-SENDSIDE-V8.md)。
 * - 自分のマイク音声のキャプチャ(会議音声はmainのシステム出力タップが担当, R15)
 * S7-19(v2): AudioContext(48kHz)+AudioWorkletで PCM16 50msフレーム(2400サンプル)化し
 * mainへIPC転送する。16k/24kへの分配はmain側の整数比ダウンサンプルが行う
 * (旧: 16k取込→24k線形アップサンプルはEpiAgentとの品質差の主因だった)。
 */

export interface AudioInputInfo {
  deviceId: string
  label: string
  isVirtualMic: boolean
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
      isVirtualMic: isVirtualMicName(d.label, virtualMicCandidates())
    }))
}

export interface CaptureHandle {
  /** S7-10: STTとミックスで共有する単一のマイクストリーム(多重getUserMedia禁止) */
  stream: MediaStream
  /** このストリームを開いたときのボイス処理設定(live遷移時の再オープン判定に使う) */
  voiceProcessing: boolean
  /** 実際に適用した制約キー(ec/ns/agc)。raw経路への収束確認に使う */
  processingKey: string
  stop(): void
}

export async function startCapture(
  deviceId: string | null,
  onFrame: (pcm16: ArrayBuffer) => void,
  opts?: {
    /** ボイス処理の一括指定。S7-19(v2)の製品マイク経路は常にfalse */
    voiceProcessing?: boolean
    /**
     * 個別制約。S7-19(v2)の製品マイク経路はEC/NS/AGCすべてfalseで
     * EpiAgentのAudioQueue直結と同等の完全raw取込にする
     */
    constraints?: { echoCancellation: boolean; noiseSuppression: boolean; autoGainControl: boolean }
  }
): Promise<CaptureHandle> {
  const vp = opts?.voiceProcessing ?? false
  const c = opts?.constraints ?? { echoCancellation: vp, noiseSuppression: vp, autoGainControl: vp }
  // S7-19(v2): 48k取込(ChromiumのSRCで固定)。ダウンサンプルはmain側の整数比変換
  const ctx = new AudioContext({ sampleRate: 48000 })
  // S7-13: 絶対パス指定はパッケージ版(file://読み込み)でFSルートを指して404になり、
  // キャプチャが無言で始まらない(devのviteサーバでは露見しない)。ページ相対で解決する
  // (documentガードはテスト環境=node向け。実rendererでは常にbaseURIを使う)
  const base = typeof document === 'undefined' ? 'file:///' : document.baseURI
  await ctx.audioWorklet.addModule(new URL('worklets/pcm16-capture.js', base).href)
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      echoCancellation: c.echoCancellation,
      noiseSuppression: c.noiseSuppression,
      autoGainControl: c.autoGainControl
    }
  })
  const source = ctx.createMediaStreamSource(stream)
  const node = new AudioWorkletNode(ctx, 'pcm16-capture')
  node.port.onmessage = (e: MessageEvent<ArrayBuffer>) => onFrame(e.data)
  // S7-19(v2): ブーストもEC/NS/AGCも持たないEpiAgent準拠のraw経路。
  // 旧SPEAK_MIX_BOOSTは原声ミックス廃止と共に削除済み
  source.connect(node)

  return {
    stream,
    voiceProcessing: vp,
    processingKey: `ec:${c.echoCancellation}/ns:${c.noiseSuppression}/agc:${c.autoGainControl}`,
    stop() {
      node.port.onmessage = null
      source.disconnect()
      stream.getTracks().forEach((t) => t.stop())
      void ctx.close()
    }
  }
}
