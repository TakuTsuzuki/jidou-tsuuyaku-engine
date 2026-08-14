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
import { startSystemTap, type SystemTapHandle } from './pipeline/capture/systemTap'
import { VoiceAgent, type VoiceAgentOptions } from './speak/voiceAgent'
import { EmbedClient, type EmbedClientOptions } from './pipeline/diarize/embedClient'
import type { LlmLane } from './pipeline/llm'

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
  | 'device-ops' // デバイス操作(CORE-3実行系。段階3=S33-3の対象)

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
    module: 'main/minutesFile.ts',
    helper: 'open -R(議事録保存後のFinder表示)',
    ownership: 'instance',
    exempt: {
      reason: '呼び出しごとの短命プロセス。常駐しないため登録簿・停止追跡が不要'
    }
  },
  {
    module: 'main/audioSetup.ts',
    helper: 'audio-setup(promisify(execFile)×7。set-default-input含むCORE-3実行系)',
    ownership: 'device-ops',
    exempt: {
      reason:
        '段階3(S33-3 デバイス操作の一元化)で管轄へ移す。プロセス生成(段階2)と' +
        'デバイス操作は別カテゴリで、ここで混ぜない(S33の段取り)。宣言には必ず含める' +
        '(2026-08-11監査: spawn/execFileのgrepからaudioSetupが漏れた数え漏れ事故の再発防止)'
    }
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
export type AppleMtLane = 'listen' | 'speak'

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
const trackedSessions = new Map<string, () => void>()

/** 診断・テスト用: 追跡中のセッションキー */
export function trackedSessionKeys(): string[] {
  return [...trackedSessions.keys()]
}

/** Listen区間のシステム出力タップ。stop()で追跡からも外れる */
export function startSystemTapSession(
  session: 'listen',
  helperPath: string,
  onFrame: (pcm16: Buffer) => void,
  onError: (msg: string) => void
): SystemTapHandle {
  const inner = startSystemTap(helperPath, onFrame, onError)
  const key = `systemTap:${session}`
  const stop = (): void => {
    trackedSessions.delete(key)
    inner.stop()
  }
  trackedSessions.set(key, stop)
  return { stop }
}

/** live区間のマイク取込ヘルパー。start/stopの区間制御は呼び出し元(LiveInterpreter)が所有 */
export function createVoiceAgent(session: 'live', options: VoiceAgentOptions): VoiceAgent {
  const agent = new VoiceAgent(options)
  trackedSessions.set(`voiceAgent:${session}`, () => agent.stop())
  return agent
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
export function stopTrackedSessions(): void {
  for (const stop of [...trackedSessions.values()]) {
    try {
      stop()
    } catch {
      // 終了経路では個別の失敗より全停止の完走を優先する(AP-09ゾンビ防止と同じ姿勢)
    }
  }
  trackedSessions.clear()
}

// ---------------------------------------------------------------------------
// 全停止(will-quit)
// ---------------------------------------------------------------------------

/**
 * 登録簿系(FMレーン・翻訳レーン・TTSレーン・whisperサーバ)の全プロセスを畳む。
 * 旧: index.tsが disposeAppleFmClients() と stopWhisperServer() を個別に呼んでいた。
 * セッション系はstopTrackedSessions()が別途担う(呼び出し位置が異なるため分ける:
 * 登録簿系はwill-quit冒頭、セッション系はguardedQuitのcleanup末尾の安全網)。
 */
export function disposeAllHelperProcesses(): void {
  disposeAppleFmClients()
  for (const translator of mtLanes.values()) translator.dispose()
  mtLanes.clear()
  for (const tts of ttsLanes.values()) tts.dispose()
  ttsLanes.clear()
  stopAllServers()
}
