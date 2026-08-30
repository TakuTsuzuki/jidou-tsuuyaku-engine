/**
 * S35-8: aiチャンネル(送出AI音声)の会議フォルダ録音。
 *
 * 録音点はSpeakの送出2関数(sendRealtimeAudio / sendTtsAudio)=「再生系へ実際に
 * 投入した音声」のミラー。S4-6の発言ログ(実送出内容)と同じ基準で音声が残る。
 *
 * - 逐次通訳: **発話1件=1ファイル**(`audio/ai-<id>.wav`。idはS4-6のme-uNN)。
 *   realtimeレーンは音声が先に流れidが確定(beginDelivery)するのは後なので、
 *   断片をメモリに溜めてid確定時に一括書き出す(発話中クラッシュはその発話のai音声
 *   のみ失う=意図した簡略化。remote/micチャンネルのクラッシュ耐性は録音器側が持つ)
 * - live(同時通訳): 連続ストリームをMeetingRecorder(ローテーション+ヘッダpatch)で
 *   `audio/ai-liveNN.wav` へ逐次書き。発話対応は会議相対msの重なりで引く(S35-4)
 *
 * targetは**断片の初回到着時に確定**する(スレッド初期化=会議フォルダ切替を跨いだ
 * 発話が、旧フォルダのWAVと新フォルダのaudio.jsonlに割れないため)。
 */
import { basename, join } from 'node:path'
import { mkdir, writeFile } from 'node:fs/promises'
import { buildWavHeader, parseWavPcm16, wavDurationMs } from '@shared/wav'
import { REALTIME_SAMPLE_RATE } from '@shared/pcm'
import { MeetingRecorder } from '../pipeline/capture/recorder'
import type { AudioLogWriter } from '../sessionLog'

/** 録音先(listenが所有する現在の会議フォルダ)。null=録音無効または会議フォルダ未開設 */
export interface AiAudioTarget {
  audioDir: string
  log: AudioLogWriter
  /** Monotonic consent part within this meeting. */
  consentEpoch: number
  /** 壁時計ms→会議相対ms(t0WallMs起点=S35-3) */
  relMs(wallMs: number): number
}

interface PendingUtterance {
  target: AiAudioTarget
  startWallMs: number
  chunks: Buffer[]
  ttsWav: Buffer | null
}

export class AiAudioRecorder {
  private utter: PendingUtterance | null = null
  private liveRec: MeetingRecorder | null = null
  private liveClosePromise: Promise<void> | null = null
  private liveSeq = 0

  constructor(
    private readonly target: () => AiAudioTarget | null,
    /** liveストリームのローテーション間隔(config.recording.chunkMs) */
    private readonly liveChunkMs: number,
    /**
     * S35-4: live AI音声はバースト供給(訳の発話中のみ)。無音区間を同一チャンクへ
     * 詰めて書くとオフセット写像が狂うため、正方向累積ドリフトで切って再アンカーする
     * (先行バッファ=負方向は再生が連続する限り正しいので切らない)
     */
    private readonly liveMaxDriftMs?: number,
    /**
     * S52-15: live録音器が書込失敗でbroken(恒久停止)へ遷移した瞬間の通知(録音器ごとに1回)。
     * 生成元(SpeakController)が既存のonMessage経路へ接続する
     */
    private readonly onBroken?: (error: unknown) => void
  ) {}

  /** 逐次通訳のrealtime音声断片(24k PCM16)。送出成功分だけ呼ぶこと */
  pushStreamChunk(buf: ArrayBuffer): void {
    const u = this.ensureUtterance()
    if (!u) return
    u.chunks.push(Buffer.from(buf.slice(0)))
  }

  /** 逐次通訳のTTS一括WAV(ローカルレーン) */
  pushTtsWav(wav: Buffer): void {
    const u = this.ensureUtterance()
    if (!u) return
    u.ttsWav = wav
  }

  private ensureUtterance(): PendingUtterance | null {
    if (this.utter) return this.utter
    const target = this.target()
    if (!target) return null
    this.utter = { target, startWallMs: Date.now(), chunks: [], ttsWav: null }
    return this.utter
  }

  /**
   * 発話id確定(S4-6 beginDelivery)で1ファイルへ書き出す。
   * ファイル書き込み成功後にopen/close行を記す(イベントが実体より先行しない)
   */
  commitUtterance(id: string): Promise<void> {
    const u = this.utter
    this.utter = null
    if (!u) return Promise.resolve()

    let wav: Buffer
    let sampleRate: number
    let durationMs: number
    if (u.ttsWav) {
      wav = u.ttsWav
      sampleRate = parseWavPcm16(u.ttsWav)?.sampleRate ?? REALTIME_SAMPLE_RATE
      durationMs = Math.round(wavDurationMs(u.ttsWav) ?? 0)
    } else if (u.chunks.length > 0) {
      const data = Buffer.concat(u.chunks)
      sampleRate = REALTIME_SAMPLE_RATE
      wav = Buffer.concat([buildWavHeader(data.length, sampleRate), data])
      durationMs = Math.round((data.length / (sampleRate * 2)) * 1000)
    } else {
      return Promise.resolve()
    }

    const file = `ai-consent${String(u.target.consentEpoch).padStart(2, '0')}-${id}.wav`
    const { target } = u
    return mkdir(target.audioDir, { recursive: true })
      .then(() => writeFile(join(target.audioDir, file), wav))
      .then(() => {
        const rel = `audio/${file}`
        target.log.logChunkOpen({
          path: rel,
          channel: 'ai',
          startMs: target.relMs(u.startWallMs),
          sampleRate
        })
        target.log.logChunkClose(rel, durationMs)
      })
      .catch((err: unknown) => {
        // 録音は補助機能。失敗しても通訳を止めない
        console.warn(`[aiAudio] ai音声の保存に失敗 ${file}: ${(err as Error).message}`)
      })
  }

  /** 発話が記録されずに終わったとき(未送出・空発話)の後始末。次発話へ持ち越さない */
  discardUtterance(): void {
    this.utter = null
  }

  /** live(同時通訳)のrealtime音声断片。連続ストリームとして逐次書き */
  pushLiveChunk(buf: ArrayBuffer): void {
    if (this.liveClosePromise) return
    if (!this.liveRec) {
      const target = this.target()
      if (!target) return
      this.liveSeq++
      const prefix = `ai-consent${String(target.consentEpoch).padStart(2, '0')}-live${String(this.liveSeq).padStart(2, '0')}`
      this.liveRec = new MeetingRecorder(
        target.audioDir,
        {
          maxTotalBytes: Infinity,
          chunkMs: this.liveChunkMs,
          sampleRate: REALTIME_SAMPLE_RATE,
          maxDriftMs: this.liveMaxDriftMs
        },
        prefix,
        {
          onChunkOpen: (path, atMs) =>
            target.log.logChunkOpen({
              path: `audio/${basename(path)}`,
              channel: 'ai',
              startMs: target.relMs(atMs),
              sampleRate: REALTIME_SAMPLE_RATE
            }),
          onChunkClose: (path, durationMs) =>
            target.log.logChunkClose(`audio/${basename(path)}`, durationMs),
          // S52-15: 書込失敗でのAI録音停止を無言にしない
          onBroken: (error) => this.onBroken?.(error)
        }
      )
    }
    this.liveRec.push(Buffer.from(buf.slice(0)))
  }

  /** liveセッション終了(stopLive/cancel)。WAVを確定しclose行まで書く */
  closeLive(): Promise<void> {
    if (this.liveClosePromise) return this.liveClosePromise
    const rec = this.liveRec
    this.liveRec = null
    if (!rec) return Promise.resolve()
    this.liveClosePromise = rec.stop().finally(() => {
      this.liveClosePromise = null
    })
    return this.liveClosePromise
  }
}
