/**
 * 入力(モノラル化済みfloat32)をPCM16に変換し、50msフレーム(800サンプル@16kHz)で
 * mainスレッドへtransferするAudioWorklet。
 * リサンプリングはAudioContext({sampleRate:16000})側が行うためここでは不要。
 */
class Pcm16CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super()
    this.frameSize = 800 // 50ms @ 16kHz
    this.buf = new Int16Array(this.frameSize)
    this.filled = 0
  }

  process(inputs) {
    const channels = inputs[0]
    if (!channels || channels.length === 0) return true
    const n = channels[0].length
    for (let i = 0; i < n; i++) {
      // ステレオはダウンミックス
      let s = 0
      for (let c = 0; c < channels.length; c++) s += channels[c][i]
      s /= channels.length
      const v = Math.max(-1, Math.min(1, s))
      this.buf[this.filled++] = (v * 0x7fff) | 0
      if (this.filled === this.frameSize) {
        const out = this.buf.buffer.slice(0)
        this.port.postMessage(out, [out])
        this.filled = 0
      }
    }
    return true
  }
}

registerProcessor('pcm16-capture', Pcm16CaptureProcessor)
