import {
  audioStatus,
  interpreterOff as defaultOff,
  interpreterOn as defaultOn,
  type InterpreterOnResult
} from '../audioSetup'
import { findVirtualMic } from '../audioPlan'

/**
 * S6-8(v4): 仮想マイクルート(既定入力の一時切替)のトランザクションマネージャ。
 *
 * 旧実装は `exitInterpreterRoute` がfire-and-forgetで、直後の `enterInterpreterRoute` と
 * 並走すると audio-state.json の復元情報が消え**既定入力が仮想マイクに固着**(マイク死亡)する
 * 実地レースがあった(逐次barge-in→同時通訳ONの典型経路)。
 *
 * v4はdesired-state方式: enter/exitは「望ましい経路」を宣言するだけで、適用は単一の
 * 直列Promiseチェーンが行う。連続する exit→enter は適用時に合流し**デバイス操作0回**
 * (逐次⇄同時の切替が高速化し、状態ファイルにも触れないためレースが構造的に消える)。
 */
export type RouteTarget = 'real' | 'vmic'

export interface RouteOps {
  on(): Promise<InterpreterOnResult>
  off(): Promise<void>
  /** 実デバイスの照合: 既定入力がいま仮想マイクか(キャッシュではなく観測=v5) */
  isVmicNow(): Promise<boolean>
}

async function defaultIsVmicNow(): Promise<boolean> {
  const st = await audioStatus()
  const vmic = findVirtualMic(st)
  return !!vmic && st.defaultInput === vmic.uid
}

export class AudioRouteManager {
  private desired: RouteTarget = 'real'
  private current: RouteTarget = 'real'
  private chain: Promise<void> = Promise.resolve()
  private lastOn: InterpreterOnResult = { ok: false, realMicName: null }
  /** テスト観測用: 実際にヘルパーを叩いた回数(合流の検証) */
  deviceOps = 0
  /**
   * S6-8(v5): ドリフト監視。BTヘッドセット(HFP)や他アプリ(Discordのマイクテスト等)が
   * 切替直後に既定入力を奪い返す実地事象があり(2026-08-07: 切替が外部に取り消され
   * AI音声が誰にも読まれない=「訳が聞こえない」の根本原因)、キャッシュ(current)と
   * 実デバイスの乖離を2秒ごとに観測して再適用する。奪い合いの無限戦争は上限で打ち切る
   */
  private driftTimer: ReturnType<typeof setInterval> | null = null
  private driftReapplies = 0
  /** ドリフト再適用の通知(SpeakControllerがonMessageへ接続) */
  onDriftMessage?: (message: string) => void

  constructor(
    private readonly ops: RouteOps = { on: defaultOn, off: defaultOff, isVmicNow: defaultIsVmicNow },
    /** 1トランザクションの上限。ヘルパーのハングでキュー全体が死なないための砦(R10) */
    private readonly opTimeoutMs = 5_000,
    private readonly driftIntervalMs = 2_000,
    private readonly maxDriftReapplies = 5
  ) {}

  /** 仮想マイク経路を要求し、適用結果(実マイク名など)を返す。 */
  async enter(): Promise<InterpreterOnResult> {
    this.desired = 'vmic'
    await this.schedule()
    if (this.current === 'vmic') return this.lastOn
    return this.lastOn.ok
      ? { ok: false, realMicName: null, reason: '経路切替が取り消されました' }
      : this.lastOn
  }

  /** 実マイクへの復元を要求(冪等)。 */
  exit(): Promise<void> {
    this.desired = 'real'
    return this.schedule()
  }

  /** アプリ終了時: 保持中でも必ず復元する。 */
  releaseAll(): Promise<void> {
    return this.exit()
  }

  private schedule(): Promise<void> {
    this.chain = this.chain.then(() => this.apply())
    return this.chain
  }

  private async apply(): Promise<void> {
    // 合流: キュー待ちの間にdesiredが元へ戻っていれば何もしない(デバイス操作0回)
    if (this.desired === this.current) return
    if (this.desired === 'vmic') {
      this.deviceOps++
      try {
        this.lastOn = await withTimeout(this.ops.on(), this.opTimeoutMs)
        // S6-8(v5): 切替の成否はキャッシュでなく実デバイスで照合する。
        // BT/他アプリに即座に奪い返された場合は1回だけ再適用を試みる
        if (this.lastOn.ok && !(await this.verified())) {
          console.warn('[route] 切替直後に既定入力が奪い返されました。再適用します')
          this.lastOn = await withTimeout(this.ops.on(), this.opTimeoutMs)
          if (this.lastOn.ok && !(await this.verified())) {
            this.lastOn = {
              ok: false,
              realMicName: this.lastOn.realMicName,
              reason: '既定入力の切替が外部(Bluetooth/他アプリ)に取り消され続けています'
            }
          }
        }
      } catch (err) {
        // タイムアウト後に実オペが完了しデバイス状態が乖離しても、次のdesired適用が是正する
        this.lastOn = { ok: false, realMicName: null, reason: (err as Error).message }
      }
      this.current = this.lastOn.ok ? 'vmic' : 'real'
      if (this.current === 'vmic') this.startDriftWatch()
      else this.stopDriftWatch()
    } else {
      this.deviceOps++
      this.stopDriftWatch()
      try {
        await withTimeout(this.ops.off(), this.opTimeoutMs)
      } catch {
        // 復元失敗でもチェーンを止めない(次のexitで再試行される)
      }
      this.current = 'real'
    }
  }

  private async verified(): Promise<boolean> {
    try {
      return await withTimeout(this.ops.isVmicNow(), this.opTimeoutMs)
    } catch {
      return true // 照合自体の失敗で切替を失敗扱いにしない(フェイルオープン)
    }
  }

  /** S6-8(v5): 通訳区間中、外部による既定入力の奪い返しを検知して再適用する */
  private startDriftWatch(): void {
    this.stopDriftWatch()
    this.driftReapplies = 0
    this.driftTimer = setInterval(() => {
      void (async () => {
        if (this.desired !== 'vmic' || this.current !== 'vmic') return
        if (await this.verified()) return
        this.driftReapplies++
        if (this.driftReapplies > this.maxDriftReapplies) {
          this.stopDriftWatch()
          this.onDriftMessage?.(
            '⚠ 既定入力の切替が他のアプリに奪われ続けています(Bluetooth通話・マイクテスト等を終了してから通訳をやり直してください)'
          )
          return
        }
        console.warn(`[route] 既定入力のドリフトを検知(${this.driftReapplies}回目)。仮想マイクへ再適用します`)
        this.current = 'real' // 観測された現実に合わせてから再適用
        void this.schedule()
      })()
    }, this.driftIntervalMs)
  }

  private stopDriftWatch(): void {
    if (this.driftTimer) clearInterval(this.driftTimer)
    this.driftTimer = null
  }
}

/**
 * S6-11: 起動時のクラッシュ復帰。前回異常終了でaudio-state.jsonが残っていれば
 * 既定入力を実マイクへ復元する(ファイルが無ければno-op)。
 */
export async function recoverAudioRouteAtStartup(): Promise<void> {
  await defaultOff().catch(() => {})
}

async function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    return await Promise.race([
      p,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`経路切替がタイムアウトしました(${ms}ms)`)), ms)
      })
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}
