/** S8-4改2: 24kHz Float32を仮想マイクのネイティブレートへ変換して連続出力する。 */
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
    // S8-14(v3): 適応再プリロール(枯渇がescalate窓内に連続→2倍、静穏→基本値へ)
    this.rePrerollMax = Math.max(
      this.rePreroll,
      Math.trunc(config.rePrerollMaxSamples ?? this.rePreroll)
    )
    this.escalateWindow = Math.max(1, Math.trunc(config.escalateWindowSamples ?? sampleRate * 5))
    this.outputClock = 0
    this.lastRebufferAt = -Infinity
    // S8-17: 連続位相リサンプル(前チャンク末尾持ち越し)とギャップ境界デクリック
    this.resamplePrev = 0
    this.hasResamplePrev = false
    this.resamplePos = 0
    this.declickRamp = Math.max(0, Math.trunc(config.declickRampSamples ?? 0))
    this.pendingFadeIn = false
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
    // S15-1: 再生位置(実際に出力した非パディングサンプル数)とアクティビティ通知
    this.playedSamples = 0
    this.pushedSamples = 0
    this.positionInterval = Math.max(1, Math.trunc(config.positionIntervalSamples ?? sampleRate / 4))
    this.sincePositionPost = 0
    this.activityHangover = Math.max(1, Math.trunc(config.activityHangoverSamples ?? sampleRate * 0.15))
    this.activityOn = false
    this.inactiveRun = 0
    // S9-6拡張v3: 出力タップ(JIDO_DEBUG時のみ有効化)。「仮想マイクへ注入したAI枝の実信号」を
    // 枯渇無音も含む時間軸どおりにmainへ届けるための蓄積バッファ
    this.tapEnabled = false
    this.tapBuf = new Float32Array(Math.max(1, Math.trunc(sampleRate / 10)))
    this.tapLen = 0

    this.port.onmessage = (event) => {
      if (event.data?.type === 'push' && !this.ending) this.push(event.data.samples)
      if (event.data?.type === 'tap') this.tapEnabled = event.data.enabled === true
      if (event.data?.type === 'end') {
        this.ending = true
        // プリロール未満の短い最終フレーズも残量を捨てずに再生する。
        if (this.size > 0) this.started = true
        this.notifyDrainedIfNeeded()
      }
    }
  }

  /**
   * S8-17: チャンク境界をまたいで位相が連続するリサンプル。前チャンクの末尾1サンプルを
   * 持ち越して補間し、境界の時間跳び(周期的クリック)を作らない。末尾1入力サンプル
   * ぶんの出力は次チャンクへ持ち越される(24kHzで約42µs)
   */
  resample(input) {
    if (!(input instanceof Float32Array) || input.length === 0) return new Float32Array()
    if (this.inputRate === this.outputRate) return input
    const extLength = input.length + (this.hasResamplePrev ? 1 : 0)
    const ext = new Float32Array(extLength)
    let base = 0
    if (this.hasResamplePrev) {
      ext[0] = this.resamplePrev
      base = 1
    }
    ext.set(input, base)
    const step = this.inputRate / this.outputRate
    const out = []
    let pos = this.resamplePos
    while (Math.floor(pos) + 1 <= extLength - 1) {
      const left = Math.floor(pos)
      const fraction = pos - left
      out.push(ext[left] + (ext[left + 1] - ext[left]) * fraction)
      pos += step
    }
    this.resamplePos = pos - (extLength - 1)
    this.resamplePrev = ext[extLength - 1]
    this.hasResamplePrev = true
    return Float32Array.from(out)
  }

  push(input) {
    const chunk = this.resample(input)
    this.pushedSamples += chunk.length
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
    if (this.activityOn) {
      this.activityOn = false
      this.port.postMessage({ type: 'activity', active: false })
    }
    this.port.postMessage({ type: 'drained' })
  }

  /**
   * S9-6拡張v3: 出力ブロック(パディング無音含む)を約100msぶん貯めてmainへ送る。
   * 無音を落とすと時間軸がずれ「注入信号と相手が聞いた音の突き合わせ」ができなくなる
   */
  tapOutput(output) {
    let offset = 0
    while (offset < output.length) {
      const take = Math.min(output.length - offset, this.tapBuf.length - this.tapLen)
      this.tapBuf.set(output.subarray(offset, offset + take), this.tapLen)
      this.tapLen += take
      offset += take
      if (this.tapLen === this.tapBuf.length) {
        this.port.postMessage({ type: 'tap', samples: this.tapBuf.slice() })
        this.tapLen = 0
      }
    }
  }

  /** S15-3/INV-4: 実出力の有無をhangover付きで通知する(ダッキングの駆動源=実再生) */
  observeActivity(readable, frameLength) {
    if (readable > 0) {
      this.inactiveRun = 0
      if (!this.activityOn) {
        this.activityOn = true
        this.port.postMessage({ type: 'activity', active: true })
      }
      return
    }
    if (!this.activityOn) return
    this.inactiveRun += frameLength
    if (this.inactiveRun >= this.activityHangover) {
      this.activityOn = false
      this.port.postMessage({ type: 'activity', active: false })
    }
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
    let readable = 0
    if (this.started) {
      const emptyRunAtEntry = this.emptyRun
      readable = Math.min(output.length, this.size)
      for (let i = 0; i < readable; i++) {
        output[i] = this.ring[this.readIndex]
        this.readIndex = (this.readIndex + 1) % this.capacity
      }
      this.size -= readable
      this.playedSamples += readable
      // S8-17: ギャップ境界のデクリック(復帰=先頭ランプアップ/枯渇開始=末尾ランプダウン)
      if (readable > 0 && this.declickRamp > 0) {
        if (emptyRunAtEntry > 0 || this.pendingFadeIn) {
          const rampIn = Math.min(readable, this.declickRamp)
          for (let k = 0; k < rampIn; k++) output[k] *= (k + 1) / rampIn
        }
        this.pendingFadeIn = false
        if (readable < output.length) {
          const rampOut = Math.min(readable, this.declickRamp)
          for (let k = 0; k < rampOut; k++) {
            output[readable - rampOut + k] *= (rampOut - 1 - k) / rampOut
          }
        }
      }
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
            // S8-14(v3): 前回の枯渇からescalate窓内なら安全マージンを2倍(上限あり)、
            // 十分静かだったら基本値へ戻す(文間=速い再開、ジッタ区間=厚いバッファ)
            if (this.outputClock - this.lastRebufferAt <= this.escalateWindow) {
              this.currentPreroll = Math.min(this.rePrerollMax, Math.max(this.rePreroll, this.currentPreroll * 2))
            } else {
              this.currentPreroll = this.rePreroll
            }
            this.lastRebufferAt = this.outputClock
            this.rebuffers += 1
            this.emptyRun = 0
            this.port.postMessage({ type: 'stats', underruns: this.underruns, rebuffers: this.rebuffers })
          }
        }
      }
    }
    this.outputClock += output.length
    if (this.tapEnabled) this.tapOutput(output)
    this.observeActivity(readable, output.length)
    this.sincePositionPost += output.length
    if (this.sincePositionPost >= this.positionInterval) {
      this.sincePositionPost = 0
      this.port.postMessage({
        type: 'position',
        playedSamples: this.playedSamples,
        pushedSamples: this.pushedSamples,
        playing: this.activityOn
      })
    }
    this.notifyDrainedIfNeeded()
    return true
  }
}

registerProcessor('pcm-stream-player', PcmStreamPlayerProcessor)
