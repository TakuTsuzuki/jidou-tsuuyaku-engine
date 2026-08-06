/**
 * TTS音声(WAV)の再生。
 * - 会議へ: BlackHole 16ch(=会議アプリのマイク)へ setSinkId でルーティング
 * - モニタ: 自分にも小さめの音量で聞かせる(BlackHole 16chが見つかった場合のみ併用)
 */

let current: HTMLAudioElement[] = []

export async function findBlackhole16(): Promise<string | null> {
  const devices = await navigator.mediaDevices.enumerateDevices()
  const d = devices.find((x) => x.kind === 'audiooutput' && /blackhole 16ch/i.test(x.label))
  return d?.deviceId ?? null
}

export async function playTts(
  wav: ArrayBuffer,
  onEnded: () => void
): Promise<{ routedToMeeting: boolean }> {
  stopTts()
  const url = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }))
  const sink = await findBlackhole16()

  const main = new Audio(url)
  const players = [main]
  if (sink) {
    await main.setSinkId(sink)
    const monitor = new Audio(url)
    monitor.volume = 0.35
    players.push(monitor)
  }
  current = players
  let done = false
  main.onended = () => {
    if (done) return
    done = true
    URL.revokeObjectURL(url)
    stopTts()
    onEnded()
  }
  await Promise.all(players.map((p) => p.play()))
  return { routedToMeeting: sink !== null }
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
