/**
 * AI音声経路の自己診断(S6-7): テストトーンをBlackHole 16ch(出力)へ再生し、
 * BlackHole 16ch(入力)で受信できるかを検証する。
 * OK: アプリ→仮想マイクの経路は正常(届かない場合は会議アプリ側のマイク固定が原因)
 * NG: 仮想マイクのループバックが機能していない(ドライバ異常)
 */

export type LoopbackResult = 'ok' | 'no-signal' | 'no-device'

export async function testVirtualMicLoopback(): Promise<LoopbackResult> {
  const devices = await navigator.mediaDevices.enumerateDevices()
  const sink = devices.find((d) => d.kind === 'audiooutput' && /blackhole 16ch/i.test(d.label))
  const source = devices.find((d) => d.kind === 'audioinput' && /blackhole 16ch/i.test(d.label))
  if (!sink || !source) return 'no-device'

  // 受信側: BH16入力を原音でキャプチャしピークを測る
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      deviceId: { exact: source.deviceId },
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false
    }
  })
  const inCtx = new AudioContext()
  const analyser = inCtx.createAnalyser()
  analyser.fftSize = 2048
  inCtx.createMediaStreamSource(stream).connect(analyser)

  // 送信側: 440Hzトーンを400ms再生
  const outCtx = new AudioContext()
  await outCtx.setSinkId(sink.deviceId)
  const osc = outCtx.createOscillator()
  const gain = outCtx.createGain()
  gain.gain.value = 0.3
  osc.frequency.value = 440
  osc.connect(gain).connect(outCtx.destination)
  osc.start()

  let peak = 0
  const buf = new Float32Array(analyser.fftSize)
  const deadline = Date.now() + 700
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 50))
    analyser.getFloatTimeDomainData(buf)
    for (const v of buf) peak = Math.max(peak, Math.abs(v))
  }

  osc.stop()
  stream.getTracks().forEach((t) => t.stop())
  void outCtx.close()
  void inCtx.close()
  return peak > 0.02 ? 'ok' : 'no-signal'
}
