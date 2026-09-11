import { config } from './config'
import {
  disposeAppleFmClients,
  getAppleFmClient,
  type AppleFmClient
} from './pipeline/appleFm'
import { AppleTranslator } from './pipeline/translate/appleMt'
import { AppleTts } from './pipeline/tts/appleTts'
import {
  ensureServer,
  stopAllServers,
  type WhisperChannel,
  type WhisperPoolConfig
} from './pipeline/stt/serverPool'
import { AppleSpeechStt, type AppleSpeechOptions } from './pipeline/stt/appleSpeech'
import type { SttProvider, SttSession } from './pipeline/stt/SttProvider'
import { startSystemTap, type SystemTapHandle } from './pipeline/capture/systemTap'
import { VoiceAgent, type VoiceAgentOptions } from './speak/voiceAgent'
import { MicFeed, type MicFeedOptions } from './audio/micFeed'
import { AcousticEchoSession, type AcousticEchoOptions } from './audio/acousticEcho'
import type { AudioFrameTiming } from './audio/frameTimeline'
import { PcmPlayer, type PcmPlayerOptions } from './audio/pcmPlayer'
import { EmbedClient, type EmbedClientOptions } from './pipeline/diarize/embedClient'
import type { LlmLane } from './pipeline/llm'
import { findVirtualMic, type AudioStatus } from './audioPlan'
import { AudioStatusReader, type InterpreterOnResult } from './audioSetup'
import type { NinjaMicWriterDiagnosticsV1 } from './audio/NinjaMicWriterDiagnostics'
import type { SetupSummary, UiLanguage } from '@shared/types'
import { resolveAudioDeviceUid } from '@shared/virtualMic'
import type { BrowserWindow } from 'electron'

/**
 * S33-2: 外部プロセス生成の単一マネージャ(T71段階2)。
 *
 * mainプロセスが起動する全ヘルパープロセスの**所有者を一元化**する。
 * S30-15がApple FMだけに入れた「lane必須+登録簿+アイドル停止」を全ヘルパーの既定にし、
 * 新しいヘルパー種別が増えても同じ強制(既定値なしの必須引数+宣言表+完全性テスト)が働く。
 *
 * **集約は「共用」ではない(CORE-1)**: lane/チャンネル別のプロセスは別のまま。
 * このファイルが一元化するのは「誰が生成・停止を所有するか」だけで、
 * プロセスを1本にまとめることではない(共用は直列化でリアルタイム性が死ぬ)。
 *
 * 前提(CORE-0b):
 * - アイドル停止は各クライアント実装(config.*.idleShutdownMs)が持ち、ここでは変えない。
 *   守っているテストは appleFm.test.ts / appleMt.test.ts(S30-15/S30-17)
 * - セッション所有(区間が寿命)にアイドル停止は不適用。区間終了=停止は呼び出し元が行い、
 *   ここでは追跡してwill-quitの安全網(stopTrackedSessions)を提供する
 * - 同種セッションは同時に1つ(listenタップ=1 / live VoiceAgent=1 /
 *   diarize EmbedClient=listen区間のremote chに1つ。listen.ts:createListenStt(diarize:true))。
 *   この前提が消えたら追跡キーを区間IDへ拡張する
 */

/** S33-1の5分類(SPECS §S33「プロセス所有権の分類」と同じ語彙) */
export type ProcessOwnership =
  | 'lane-registry' // lane別に1プロセス(登録簿が使い回しを保証)
  | 'channel-registry' // チャンネル別に1プロセス(whisper)
  | 'session' // 区間ごとに起動し、区間終了で必ず停止
  | 'single' // アプリに1つ(T71対象外の別系統)
  | 'instance' // 呼び出しごとの短命プロセス(登録簿不要)
  | 'device-ops' // デバイス操作(CORE-3実行系。S33-3で管轄化済み: 切替は実行権acquireDeviceOps経由)

export interface HelperProcessDeclaration {
  /** src/ からの相対パス。完全性テストがchild_process import元とこのキーで突合する */
  module: string
  /** 何を起動するか(人間向け) */
  helper: string
  ownership: ProcessOwnership
  /** マネージャの取得API名(managedの場合)。テストがexportの実在を検証する */
  acquisition?: string
  /** マネージャ管轄外の理由(exemptの場合)。理由なしのexemptはテストが落とす */
  exempt?: { reason: string }
  /** S33-1: 共有を許す資源の宣言。前提(guardedBy)が消えたら分離が必要 */
  shared?: { shared: true; reason: string; guardedBy: string }
}

/**
 * 宣言表: `node:child_process` をimportするsrc配下の全ファイル。
 * **新しいヘルパーを足すときは必ずここへ行を足す**(SPECS §S33の表更新と同じ運用)。
 * 完全性は tests/helperProcesses.test.ts が機械検証する(grep数え漏れの再発防止)。
 */
export const HELPER_PROCESS_DECLARATIONS: readonly HelperProcessDeclaration[] = [
  {
    module: 'main/pipeline/appleFm.ts',
    helper: 'llm-apple serve(lane別常駐)+ swiftcリビルド・可用性probe(instance)',
    ownership: 'lane-registry',
    acquisition: 'getFmLane'
  },
  {
    module: 'main/pipeline/translate/appleMt.ts',
    helper: 'translate-apple serve(lane別常駐)+ swiftcリビルド・ペアprobe(instance)',
    ownership: 'lane-registry',
    acquisition: 'getMtLane'
  },
  {
    module: 'main/pipeline/tts/appleTts.ts',
    helper: 'tts-apple serve(lane別常駐)+ swiftcリビルド・声probe(instance)',
    ownership: 'lane-registry',
    acquisition: 'getTtsLane'
  },
  {
    module: 'main/pipeline/stt/appleSpeech.ts',
    helper: 'stt-apple(SpeechAnalyzerのch別ストリーミングセッション+readiness probe)',
    ownership: 'session',
    acquisition: 'createAppleSpeechProvider'
  },
  {
    module: 'main/pipeline/stt/serverPool.ts',
    helper: 'whisper-server(ch別常駐)+ lsofポート所有者検出(instance)',
    ownership: 'channel-registry',
    acquisition: 'ensureWhisperServer',
    shared: {
      shared: true,
      reason:
        '逐次通訳STTは自分chのwhisper:8179を共用する(speak/consecutive.tsがchannel:my)。' +
        'recordingとidle-meが同時に推論しないため直列化事故にならない',
      guardedBy: 'micRouting(recordingとidle-meを排他に振り分ける純関数。PRINCIPLES CORE-1)'
    }
  },
  {
    module: 'main/pipeline/capture/systemTap.ts',
    helper: 'audio-tap(Listen区間のシステム出力タップ)',
    ownership: 'session',
    acquisition: 'startSystemTapSession'
  },
  {
    module: 'main/speak/voiceAgent.ts',
    helper: 'audio-feed(live区間のマイク取込→24kHz送出)',
    ownership: 'session',
    acquisition: 'createVoiceAgent'
  },
  {
    module: 'main/audio/micFeed.ts',
    helper:
      'audio-feed(S33-4a: 自分マイクのネイティブ取込。' +
      'mic=Listen/Speak取込区間の48k取込 / self-test=S6-7自己診断)',
    ownership: 'session',
    acquisition: 'createMicFeed'
  },
  {
    module: 'main/audio/acousticEcho.ts',
    helper: 'audio-aec(Listen区間のsystem-audio参照WebRTC AEC3)',
    ownership: 'session',
    acquisition: 'createAcousticEchoSession'
  },
  {
    module: 'main/audio/pcmPlayer.ts',
    helper:
      'audio-play --stream(S33-4b: AI音声のネイティブ再生。speak-tts=逐次TTS区間 / ' +
      'speak-stream=realtime・live音声ストリーム区間 / self-test=S6-7自己診断。' +
      'CORE-1: 逐次TTSとlive音声は別プロセス=共用しない)',
    ownership: 'session',
    acquisition: 'createPcmPlayer'
  },
  {
    module: 'main/pipeline/diarize/embedClient.ts',
    helper: 'ELECTRON_RUN_AS_NODE子プロセス(sherpa-onnx話者埋め込みの隔離)',
    ownership: 'session',
    acquisition: 'createEmbedClient'
  },
  {
    module: 'main/hotkeys.ts',
    helper: 'fn-listener(PTTキー監視)+ swiftcリビルド',
    ownership: 'single',
    exempt: {
      reason:
        'PTT監視は別系統(T71対象外。HANDOVER §1.5)。アプリに1つで、' +
        '起動/停止はindex.tsのsettings反映が所有する。音声経路と混ぜない'
    }
  },
  {
    module: 'main/shortcutService.ts',
    helper: 'fn-listener shortcut service transport (ChildProcess type only)',
    ownership: 'single',
    exempt: { reason: 'UiIpcRegistry owns one shortcut service and disposes it on quit; transport rejects pending replies on exit and never starts audio.' }
  },
  {
    module: 'main/hotkeyClaims.ts',
    helper: 'fn-listener --scan/claim/restore-hotkeys + activateSettings',
    ownership: 'instance',
    exempt: { reason: 'Short-lived preference operations with deadlines; claims serialized by the UI runtime, separate from audio capture.' }
  },
  {
    module: 'main/minutesFile.ts',
    helper: 'open -R(議事録保存後のFinder表示)',
    ownership: 'instance',
    exempt: {
      reason: '呼び出しごとの短命プロセス。常駐しないため登録簿・停止追跡が不要'
    }
  },
  {
    module: 'main/commercial/credentialReader.ts',
    helper: '同一product executableのcredential隔離worker(S55。Keychain同期readをmain thread外へ隔離)',
    ownership: 'instance',
    exempt: {
      reason:
        '起動window表示後に1回だけ生成する短命process。AbortSignal+deadlineがSIGKILLを所有し、' +
        '音声helperのlane/session登録簿とは寿命も権限も共有しない'
    }
  },
  {
    module: 'main/commercial/credentialWorker.ts',
    helper: 'lsof(exact parent executable identity probe。credential worker内の短命検査)',
    ownership: 'instance',
    exempt: {
      reason: '隔離worker内の1回限りの親process検査。常駐せず、結果を使った後はworkerごと終了する'
    }
  },
  {
    module: 'main/personal/credentialReader.ts',
    helper: '同一product executableのPersonal API key隔離worker(S55 v2。Keychain同期readをmain thread外へ隔離)',
    ownership: 'instance',
    exempt: {
      reason:
        '起動window表示後に1回だけ生成する短命process。AbortSignal+deadlineがSIGKILLを所有し、' +
        '音声helperのlane/session登録簿とは寿命も権限も共有しない'
    }
  },
  {
    module: 'main/personal/credentialWorker.ts',
    helper: 'lsof(exact parent executable identity probe。Personal credential worker内の短命検査)',
    ownership: 'instance',
    exempt: {
      reason: '隔離worker内の1回限りの親process検査。常駐せず、結果を使った後はworkerごと終了する'
    }
  },
  {
    module: 'main/audioSetup.ts',
    helper:
      'audio-setup(単発device opsとmic監視区間のread-only serve-status)。' +
      '既定入力の切替は実行権acquireDeviceOps経由のみ。読み取り/セットアップ/復元専用は' +
      '非排他API(audioDeviceStatus/virtualMicInUse/ensureAudioDrivers/' +
      'removeLegacyAudioAggregate/restoreDefaultInput)',
    ownership: 'device-ops',
    acquisition: 'acquireDeviceOps'
  }
]

// ---------------------------------------------------------------------------
// レーン登録簿(lane別に1つ。lane必須・既定値なし=S30-15/AP-16の「型で相乗り不可能」)
// ---------------------------------------------------------------------------

/**
 * FMレーンの取得。実体の登録簿はS30-15の getAppleFmClient(appleFm.ts)のまま
 * (appleFm.test.tsのS30-15系5本=CORE-1の本体をそのまま生かす)。
 * 消費者向けの入口をここへ一本化し、configの結線もここが持つ。
 */
export function getFmLane(lane: LlmLane): AppleFmClient {
  return getAppleFmClient(lane, config.appleFm)
}

/** 翻訳レーン: listen=相手ch字幕 / speak=逐次通訳(S30-9。互いを待たせない) */
/**
 * S45-1: 'listen'=相手ch字幕 / 'listen-me'=自分ch字幕 / 'speak'=逐次通訳。
 * 'minutes'=背景の生成本文の言語修復。字幕とは共有しない。
 * 相手と自分の字幕翻訳が同一レーンを共有すると、同時発話(クロストーク)で
 * 先着順の直列待ちになり、速報訳のテールがp95 6.4sまで伸びた(ストレス実測)。
 * CORE-1: レーンは互いをブロックしない
 */
export type AppleMtLane = 'listen' | 'listen-me' | 'speak' | 'minutes'

const mtLanes = new Map<AppleMtLane, AppleTranslator>()

export function getMtLane(lane: AppleMtLane): AppleTranslator {
  const existing = mtLanes.get(lane)
  if (existing) return existing
  const translator = new AppleTranslator({ ...config.appleMt, lane })
  mtLanes.set(lane, translator)
  return translator
}

/** TTSレーン: speak=逐次通訳 / live=同時通訳の文単位合成(S30-4) */
export type AppleTtsLane = 'speak' | 'live'

const ttsLanes = new Map<AppleTtsLane, AppleTts>()

export function getTtsLane(lane: AppleTtsLane): AppleTts {
  const existing = ttsLanes.get(lane)
  if (existing) return existing
  const tts = new AppleTts(config.appleTts)
  ttsLanes.set(lane, tts)
  return tts
}

// ---------------------------------------------------------------------------
// チャンネル登録簿(whisper-server。実体の登録簿はserverPool.tsのポート別Map)
// ---------------------------------------------------------------------------

/** whisperサーバの取得。channel必須・既定値なし(S1-9のch別プロセスを型で強制) */
export function ensureWhisperServer(
  cfg: WhisperPoolConfig,
  channel: WhisperChannel
): Promise<number> {
  return ensureServer(cfg, channel)
}

// ---------------------------------------------------------------------------
// セッション所有(区間が寿命。アイドル停止は不適用、区間終了=停止を追跡する)
// ---------------------------------------------------------------------------

/** 追跡キー: `<ヘルパー>:<区間>`。同種セッションは同時に1つ(冒頭の前提を参照) */
const trackedSessions = new Map<string, () => void | Promise<void>>()

/**
 * SpeechAnalyzer STTはremote/myを別プロセスにし、一方の結果列がもう一方を待たせない。
 * providerの生成は軽量で、プロセスはstart〜closeの区間だけ存在する。
 */
export function createAppleSpeechProvider(
  options: AppleSpeechOptions = config.appleStt
): SttProvider {
  const provider = new AppleSpeechStt(options)
  return {
    get name() { return provider.name },
    start: async (sessionOptions) => {
      const inner = await provider.start(sessionOptions)
      const key = `appleSpeech:${sessionOptions.channel ?? 'remote'}`
      let closed = false
      const close = async (): Promise<void> => {
        if (closed) return
        closed = true
        trackedSessions.delete(key)
        await inner.close()
      }
      trackedSessions.set(key, close)
      const session: SttSession = {
        capabilities: inner.capabilities,
        providesTranslations: inner.providesTranslations,
        sendAudio: (pcm16) => inner.sendAudio(pcm16),
        flush: inner.flush ? () => inner.flush?.() : undefined,
        close
      }
      return session
    }
  }
}

/**
 * T116: audioDeviceStatusで選択に使った同じスナップショットだけをUID解決の正にする。
 * 各クラスはstart時にこのclosureを呼ぶため、生成後に観測された最新statusにも追従する。
 */
let latestAudioDevices: AudioStatus['devices'] = []
const cachedDeviceUidForName = (deviceName: string): string | null =>
  resolveAudioDeviceUid(latestAudioDevices, deviceName)

/** 診断・テスト用: 追跡中のセッションキー */
export function trackedSessionKeys(): string[] {
  return [...trackedSessions.keys()]
}

/** Listen区間のシステム出力タップ。stop()で追跡からも外れる */
export function startSystemTapSession(
  session: 'listen',
  helperPath: string,
  onFrame: (pcm16: Buffer, timing: AudioFrameTiming) => void,
  onError: (msg: string) => void
): SystemTapHandle {
  const inner = startSystemTap(helperPath, onFrame, onError)
  const key = `systemTap:${session}`
  const stop = (): void => {
    trackedSessions.delete(key)
    inner.stop()
  }
  trackedSessions.set(key, stop)
  return { ready: inner.ready, stop }
}

/** live区間のマイク取込ヘルパー。start/stopの区間制御は呼び出し元(LiveInterpreter)が所有 */
export function createVoiceAgent(session: 'live', options: VoiceAgentOptions): VoiceAgent {
  const agent = new VoiceAgent({ deviceUidForName: cachedDeviceUidForName, ...options })
  trackedSessions.set(`voiceAgent:${session}`, () => agent.stop())
  return agent
}

/**
 * S33-4a: 自分マイクのネイティブ取込セッション。
 * mic=Listen/Speak取込区間(区間判=micRouting.myMicCaptureActive。start/stopは
 * MicSessionControllerが所有) / self-test=S6-7の診断区間。
 * VoiceAgent(live)と同じaudio-feedバイナリだが**プロセスは別**(CORE-1: 集約は共用ではない)
 */
export type MicFeedSession = 'mic' | 'self-test'

export function createMicFeed(session: MicFeedSession, options: MicFeedOptions): MicFeed {
  const feed = new MicFeed({ deviceUidForName: cachedDeviceUidForName, ...options })
  trackedSessions.set(`micFeed:${session}`, () => feed.stop())
  return feed
}

/** S64: Listen区間のremote参照+mic captureを処理する単一AEC3 session。 */
export function createAcousticEchoSession(
  session: 'listen',
  options: AcousticEchoOptions
): AcousticEchoSession {
  const processor = new AcousticEchoSession(options)
  trackedSessions.set(`acousticEcho:${session}`, () => processor.stop())
  return processor
}

/**
 * S33-4b: AI音声のネイティブ再生セッション(audio-play --stream)。
 * speak-tts=逐次TTSのWAV再生区間 / speak-stream=realtime・live音声ストリーム区間 /
 * self-test=S6-7自己診断のテストトーン。区間制御(start/end/abort)は所有者
 * (speak/playback.ts)が持つ。逐次TTSとlive音声は**別プロセス**(CORE-1: 集約は共用ではない)
 */
export type PcmPlayerSession = 'speak-tts' | 'speak-stream' | 'self-test'

export function createPcmPlayer(session: PcmPlayerSession, options: PcmPlayerOptions): PcmPlayer {
  const player = new PcmPlayer({ deviceUidForName: cachedDeviceUidForName, ...options })
  trackedSessions.set(`pcmPlayer:${session}`, () => player.abort())
  return player
}

/** diarize区間(=Listen区間のremote ch)の話者埋め込みヘルパー。close()は呼び出し元が所有 */
export function createEmbedClient(session: 'diarize', options: EmbedClientOptions): EmbedClient {
  const client = new EmbedClient(options)
  trackedSessions.set(`embedClient:${session}`, () => client.close())
  return client
}

/**
 * will-quit安全網: 追跡中の全セッションを停止する。
 * 各stop/closeは冪等なので、区間の所有者(tap?.stop / speak.stopLive / listen.stop)が
 * 先に停止していても二重停止にならない。
 */
export async function stopTrackedSessions(): Promise<void> {
  const stops = [...trackedSessions.values()]
  trackedSessions.clear()
  await Promise.allSettled(stops.map(async (stop) => {
    try {
      await stop()
    } catch {
      // 終了経路では個別の失敗より全停止の完走を優先する(AP-09ゾンビ防止と同じ姿勢)
    }
  }))
}

// ---------------------------------------------------------------------------
// デバイス操作(S33-3: CORE-3実行系=audioSetup.tsの管轄化)
// ---------------------------------------------------------------------------

/**
 * audioSetupはelectron(app/dialog)に依存するため、必要時にだけ読み込む。
 * デバイス操作は呼び出しごとの短命execFileで常駐プロセスを持たない
 * (だからdisposeAllHelperProcessesの対象外=will-quitの復元がヘルパー全停止と独立に走る)。
 */
type AudioSetupModule = typeof import('./audioSetup')
let audioSetupLoader: Promise<AudioSetupModule> | null = null
const loadAudioSetup = (): Promise<AudioSetupModule> => (audioSetupLoader ??= import('./audioSetup'))

export type { InterpreterOnResult } from './audioSetup'

/**
 * デバイス操作の実行権の保持者。unionの要素は常に「実行権を持ちうる系統」の全列挙で、
 * 現在は仮想マイクルート(AudioRouteManager)の1系統だけ。
 * 2系統目を足すときは、既定入力の奪い合い(ドリフト応酬→AudioUnitRender -10863で
 * マイク無音。index.tsの二重起動防止と同じ実地事故)にならない設計根拠を書くこと。
 */
export type DeviceOpsOwner = 'audio-route'

/** デバイス操作の実行権(S33-3)。既定入力を切り替えられるのはこのハンドルだけ */
export interface DeviceOps {
  /** S6-8: 既定入力→仮想マイク(通訳モード区間の開始) */
  on(): Promise<InterpreterOnResult>
  /** S6-8: 既定入力を実マイクへ復元(通訳モード区間の終了) */
  off(): Promise<void>
  /** S6-8(v5): 既定入力がいま仮想マイクか(キャッシュではなく実デバイスの観測) */
  isVmicNow(): Promise<boolean>
  /** 実行権の返上(以後このハンドルは失効)。プロダクションでは呼ばない(実行権はアプリと同寿命) */
  release(): void
}

let deviceOpsHolder: DeviceOpsOwner | null = null
let deviceOpsGeneration = 0

/**
 * デバイス操作の実行権を取得する。**アプリ内で同時に1系統だけ**(CORE-3/S33-3):
 * 型はDeviceOpsOwner(唯一の要素)が、実行時は保持中の二重取得throwが強制する。
 * AudioRouteManagerのdesired-state直列キュー(S6-8 v4)はこの単一実行権の「使い方」であり、
 * キューの直列性は「切替がこの1系統からしか発行されない」ことに裏づけられる。
 */
export function acquireDeviceOps(owner: DeviceOpsOwner): DeviceOps {
  if (deviceOpsHolder !== null) {
    throw new Error(
      `デバイス操作の実行権は取得済みです(保持者: ${deviceOpsHolder})。` +
        '既定入力を操作できるのはアプリ内で同時に1系統だけ(CORE-3/S33-3)'
    )
  }
  deviceOpsHolder = owner
  const generation = ++deviceOpsGeneration
  const guard = (): void => {
    if (deviceOpsHolder !== owner || generation !== deviceOpsGeneration) {
      throw new Error('返上済みのデバイス操作ハンドルです(S33-3)')
    }
  }
  return {
    on: async () => {
      guard()
      return (await loadAudioSetup()).interpreterOn()
    },
    off: async () => {
      guard()
      return (await loadAudioSetup()).interpreterOff()
    },
    isVmicNow: async () => {
      guard()
      const st = await (await loadAudioSetup()).audioStatus()
      const vmic = findVirtualMic(st)
      return !!vmic && st.defaultInput === vmic.uid
    },
    release: () => {
      if (deviceOpsHolder === owner && generation === deviceOpsGeneration) deviceOpsHolder = null
    }
  }
}

/**
 * 復元専用の非排他安全網。実行権と独立に「既定入力→実マイクの復元(off)」だけを許す。
 * 前提(CORE-0b): 復元は冪等で、仮想マイクへ切り替える能力を含まないため奪い合いにならない。
 * CORE-3の最優先事項は「idleで必ず復元」なので、実行権保持者の生死に依存させない
 * (起動時S6-11=保持者誕生前 / will-quitでspeak未生成の異常系)。
 */
export function restoreDefaultInput(
  context: 'startup-recovery' | 'will-quit-fallback'
): Promise<void> {
  void context // 呼び出し元の自己申告(将来のログ・診断用)。復元の挙動は変えない
  return loadAudioSetup().then((mod) => mod.interpreterOff())
}

/** 読み取り(非排他): デバイス一覧と既定入出力。CoreAudioの状態を変更しない */
export function audioDeviceStatus(): Promise<AudioStatus> {
  return loadAudioSetup().then(async (mod) => {
    const status = await mod.audioStatus()
    latestAudioDevices = status.devices
    return status
  })
}

/** One observation child for the normal mic interval; routing checks keep the one-shot API above. */
export function createAudioDeviceStatusReader(session: 'mic'): { read(): Promise<AudioStatus>; stop(): void } {
  const reader = new AudioStatusReader()
  const owner = {
    read: async (): Promise<AudioStatus> => {
      const status = await reader.read()
      latestAudioDevices = status.devices
      return status
    },
    stop: (): void => reader.stop()
  }
  trackedSessions.set(`audioStatus:${session}`, () => owner.stop())
  return owner
}

/** 読み取り(非排他): 仮想マイクを誰かが読んでいるか(R11-2。通訳区間の経路ヘルス) */
export function virtualMicInUse(): Promise<boolean> {
  return loadAudioSetup().then((mod) => mod.isVirtualMicInUse())
}

/** Read-only nmws ABI consumer routed through the single helper manager. */
export function ninjaMicWriterDiagnostics(): Promise<NinjaMicWriterDiagnosticsV1> {
  return loadAudioSetup().then((mod) => mod.ninjaMicWriterDiagnostics())
}

/** セットアップ(非排他・短命): 仮想マイクドライバの自動導入(S6-1)。既定入力に触れない */
export function ensureAudioDrivers(
  parent: BrowserWindow | null,
  uiLanguage: UiLanguage = 'ja'
): Promise<SetupSummary> {
  return loadAudioSetup().then((mod) => mod.ensureDrivers(parent, uiLanguage))
}

/** 掃除(非排他・短命): 旧方式(複数出力装置)の残骸削除。既定入力に触れない */
export function removeLegacyAudioAggregate(): Promise<void> {
  return loadAudioSetup().then((mod) => mod.removeLegacyAggregate())
}

// ---------------------------------------------------------------------------
// 全停止(will-quit)
// ---------------------------------------------------------------------------

/**
 * 登録簿系(FMレーン・翻訳レーン・TTSレーン・whisperサーバ)の全プロセスを畳む。
 * 旧: index.tsが disposeAppleFmClients() と stopWhisperServer() を個別に呼んでいた。
 * セッション系はstopTrackedSessions()が別途担う(呼び出し位置が異なるため分ける:
 * 登録簿系はwill-quit冒頭、セッション系はguardedQuitのcleanup末尾の安全網)。
 * **デバイス操作(S33-3)はここで畳まない**: 既定入力の復元(off/releaseAll)は
 * この全停止と独立に必ず走る(CORE-3「idleで必ず復元」が最優先。テストが固定)。
 */
export function disposeAllHelperProcesses(): void {
  disposeAppleFmClients()
  for (const translator of mtLanes.values()) translator.dispose()
  mtLanes.clear()
  for (const tts of ttsLanes.values()) tts.dispose()
  ttsLanes.clear()
  stopAllServers()
}
