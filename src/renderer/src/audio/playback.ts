/**
 * TTS音声(WAV)の再生。
 * - 会議へ: BlackHole 16ch(=会議アプリのマイク)へ setSinkId でルーティング
 * スピーカーへのフォールバックやモニタ再生は行わない。
 */

let current: HTMLAudioElement[] = []

export async function findBlackhole16(): Promise<string | null> {
  let devices = await navigator.mediaDevices.enumerateDevices()
  const outputs = devices.filter((device) => device.kind === 'audiooutput')
  if (outputs.length > 0 && outputs.every((device) => device.label.trim() === '')) {
    try {
      // デバイスラベルはメディア許可取得前だと空になるため、一時的に許可を解放する。
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      stream.getTracks().forEach((track) => track.stop())
      devices = await navigator.mediaDevices.enumerateDevices()
    } catch {
      // 許可拒否時はラベル未解決のまま安全側(BH16なし)として扱う。
    }
  }
  const d = devices.find((x) => x.kind === 'audiooutput' && /blackhole 16ch/i.test(x.label))
  return d?.deviceId ?? null
}

export async function playTts(
  wav: ArrayBuffer,
  onEnded: () => void
): Promise<{ routedToMeeting: boolean }> {
  stopTts()
  const sink = await findBlackhole16()
  if (!sink) {
    queueMicrotask(onEnded)
    return { routedToMeeting: false }
  }

  const url = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }))
  const main = new Audio(url)
  try {
    await main.setSinkId(sink)
  } catch {
    main.pause()
    main.src = ''
    URL.revokeObjectURL(url)
    queueMicrotask(onEnded)
    return { routedToMeeting: false }
  }
  current = [main]
  let done = false
  main.onended = () => {
    if (done) return
    done = true
    URL.revokeObjectURL(url)
    stopTts()
    onEnded()
  }
  try {
    await main.play()
    return { routedToMeeting: true }
  } catch {
    if (current.includes(main)) current = current.filter((player) => player !== main)
    main.pause()
    main.src = ''
    URL.revokeObjectURL(url)
    queueMicrotask(onEnded)
    return { routedToMeeting: false }
  }
}

/** 仮想マイク(BlackHole 16ch)が出力デバイスとして存在するか */
export async function hasVirtualMic(): Promise<boolean> {
  const devices = await navigator.mediaDevices.enumerateDevices()
  return devices.some((d) => d.kind === 'audiooutput' && /blackhole 16ch/i.test(d.label))
}

export function stopTts(): void {
  for (const p of current) {
    p.pause()
    p.src = ''
  }
  current = []
}
