/** S8-4改2: 24kHz Float32をBH16のネイティブレートへ変換して連続出力する。 */
class PcmStreamPlayerProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super()
    const config = options.processorOptions ?? {}
    this.inputRate = Number(config.inputRate ?? 24000)
    this.outputRate = sampleRate
    this.capacity = Math.max(1, Math.trunc(config.capacitySamples ?? sampleRate * 30))
    this.preroll = Math.min(
      this.capacity,
      Math.max(0, Math.trunc(config.prerollSamples ?? sampleRate * 0.7))
    )
    this.rePreroll = Math.min(
      this.capacity,
      Math.max(0, Math.trunc(config.rePrerollSamples ?? this.preroll))
    )
    this.rebufferAfter = Math.max(1, Math.trunc(config.rebufferAfterSamples ?? sampleRate * 0.25))
    this.ring = new Float32Array(this.capacity)
    this.readIndex = 0
    this.writeIndex = 0
    this.size = 0
    this.started = this.preroll === 0
    this.currentPreroll = this.preroll
    this.emptyRun = 0
    this.underruns = 0
    this.rebuffers = 0
    this.ending = false
    this.drained = false

    this.port.onmessage = (event) => {
      if (event.data?.type === 'push' && !this.ending) this.push(event.data.samples)
      if (event.data?.type === 'end') {
        this.ending = true
        // プリロール未満の短い最終フレーズも残量を捨てずに再生する。
        if (this.size > 0) this.started = true
        this.notifyDrainedIfNeeded()
      }
    }
  }

  resample(input) {
    if (!(input instanceof Float32Array) || input.length === 0) return new Float32Array()
    if (this.inputRate === this.outputRate) return input
    const outputLength = Math.max(
      1,
      Math.round((input.length * this.outputRate) / this.inputRate)
    )
    const output = new Float32Array(outputLength)
    const sourceStep = this.inputRate / this.outputRate
    for (let i = 0; i < outputLength; i++) {
      const position = i * sourceStep
      const left = Math.min(input.length - 1, Math.floor(position))
      const right = Math.min(input.length - 1, left + 1)
      const fraction = position - left
      output[i] = input[left] + (input[right] - input[left]) * fraction
    }
    return output
  }

  push(input) {
    const chunk = this.resample(input)
    for (let offset = Math.max(0, chunk.length - this.capacity); offset < chunk.length; offset++) {
      if (this.size === this.capacity) {
        this.readIndex = (this.readIndex + 1) % this.capacity
        this.size--
      }
      this.ring[this.writeIndex] = chunk[offset]
      this.writeIndex = (this.writeIndex + 1) % this.capacity
      this.size++
    }
  }

  notifyDrainedIfNeeded() {
    if (!this.ending || this.size !== 0 || this.drained) return
    this.drained = true
    this.port.postMessage({ type: 'drained' })
  }

  process(_inputs, outputs) {
    const channels = outputs[0]
    for (const output of channels) output.fill(0)
    const output = channels[0]
    if (!output) return true

    if (!this.started && this.size >= this.currentPreroll) {
      this.started = true
      this.emptyRun = 0
    }
    if (this.started) {
      const readable = Math.min(output.length, this.size)
      for (let i = 0; i < readable; i++) {
        output[i] = this.ring[this.readIndex]
        this.readIndex = (this.readIndex + 1) % this.capacity
      }
      this.size -= readable
      // S8-4改3: フレーズ途中の欠落はカウント、一定以上の連続無音は「フレーズ終端」
      // とみなして次フレーズを再プリロールで受ける(バースト到着のジッタを吸収)
      if (!this.ending) {
        if (readable > 0 && this.emptyRun > 0) {
          this.underruns += 1
          this.emptyRun = 0
          this.port.postMessage({ type: 'stats', underruns: this.underruns, rebuffers: this.rebuffers })
        }
        if (readable < output.length) {
          this.emptyRun += output.length - readable
          if (this.emptyRun >= this.rebufferAfter) {
            this.started = false
            this.currentPreroll = this.rePreroll
            this.rebuffers += 1
            this.emptyRun = 0
            this.port.postMessage({ type: 'stats', underruns: this.underruns, rebuffers: this.rebuffers })
          }
        }
      }
    }
    this.notifyDrainedIfNeeded()
    return true
  }
}

registerProcessor('pcm-stream-player', PcmStreamPlayerProcessor)
