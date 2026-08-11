/**
 * TTS音声(WAV)の再生。
 * - 会議へ: 仮想マイク(=会議アプリのマイク)へ setSinkId でルーティング
 * スピーカーへのフォールバックやモニタ再生は行わない。
 */
import { resolveVirtualMicName } from '@shared/virtualMic'
import { virtualMicCandidates } from './virtualMicPrefs'

let current: HTMLAudioElement[] = []

export async function findVirtualMic(): Promise<string | null> {
  let devices = await navigator.mediaDevices.enumerateDevices()
  const debugOutputs = (): string =>
    devices
      .filter((device) => device.kind === 'audiooutput')
      .map((device) => device.label || '(no-label)')
      .join(' | ')
  const initialOutputs = devices.filter((device) => device.kind === 'audiooutput')
  if (initialOutputs.length > 0 && initialOutputs.every((device) => device.label.trim() === '')) {
    try {
      // デバイスラベルはメディア許可取得前だと空になるため、一時的に許可を解放する。
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      stream.getTracks().forEach((track) => track.stop())
      devices = await navigator.mediaDevices.enumerateDevices()
    } catch {
      // 許可拒否時はラベル未解決のまま安全側(仮想マイクなし)として扱う。
    }
  }
  const outputs = devices.filter((device) => device.kind === 'audiooutput')
  const name = resolveVirtualMicName(
    outputs.map((device) => device.label),
    virtualMicCandidates()
  )
  const d = name
    ? outputs.find((device) => device.label.toLowerCase() === name.toLowerCase())
    : undefined
  if (!d) console.log(`[dbg] findVirtualMic: 未解決 outputs=[${debugOutputs()}]`)
  return d?.deviceId ?? null
}

export async function playTts(
  wav: ArrayBuffer,
  onEnded: () => void
): Promise<{ routedToMeeting: boolean }> {
  stopTts()
  const sink = await findVirtualMic()
  if (!sink) {
    // S30-7: 「相手に未送出」の原因(sink未解決)をmainのログへ残す(調査可能性)
    console.log(
      `[dbg] playTts: 仮想マイクのsinkが見つかりません candidates=${virtualMicCandidates().join('|')}`
    )
    queueMicrotask(onEnded)
    return { routedToMeeting: false }
  }

  const head = new Uint8Array(wav.slice(0, 16))
  console.log(
    `[dbg] playTts: wav bytes=${wav.byteLength} head=${String.fromCharCode(...head.slice(0, 4))}/${String.fromCharCode(...head.slice(8, 12))} hex=${[...head].map((b) => b.toString(16).padStart(2, '0')).join('')}`
  )
  const url = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }))
  const main = new Audio(url)
  try {
    await main.setSinkId(sink)
  } catch (err) {
    console.log(`[dbg] playTts: setSinkId失敗 sink=${sink}: ${(err as Error).message}`)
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
    console.log(`[dbg] playTts: 再生開始 sink=${sink} bytes=${wav.byteLength}`)
    return { routedToMeeting: true }
  } catch (err) {
    console.log(`[dbg] playTts: play()失敗 sink=${sink}: ${(err as Error).message}`)
    if (current.includes(main)) current = current.filter((player) => player !== main)
    main.pause()
    main.src = ''
    URL.revokeObjectURL(url)
    queueMicrotask(onEnded)
    return { routedToMeeting: false }
  }
}

/** 仮想マイクが出力デバイスとして存在するか */
export async function hasVirtualMic(): Promise<boolean> {
  const devices = await navigator.mediaDevices.enumerateDevices()
  return resolveVirtualMicName(
    devices.filter((device) => device.kind === 'audiooutput').map((device) => device.label),
    virtualMicCandidates()
  ) !== null
}

export function stopTts(): void {
  for (const p of current) {
    p.pause()
    p.src = ''
  }
  current = []
}
