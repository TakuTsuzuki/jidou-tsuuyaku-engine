import {
  interpreterOff as defaultOff,
  interpreterOn as defaultOn,
  type InterpreterOnResult
} from '../audioSetup'

/**
 * S6-8(v4): BH16ルート(既定入力の一時切替)のトランザクションマネージャ。
 *
 * 旧実装は `exitInterpreterRoute` がfire-and-forgetで、直後の `enterInterpreterRoute` と
 * 並走すると audio-state.json の復元情報が消え**既定入力がBH16に固着**(マイク死亡)する
 * 実地レースがあった(逐次barge-in→同時通訳ONの典型経路)。
 *
 * v4はdesired-state方式: enter/exitは「望ましい経路」を宣言するだけで、適用は単一の
 * 直列Promiseチェーンが行う。連続する exit→enter は適用時に合流し**デバイス操作0回**
 * (逐次⇄同時の切替が高速化し、状態ファイルにも触れないためレースが構造的に消える)。
 */
export type RouteTarget = 'real' | 'bh16'

export interface RouteOps {
  on(): Promise<InterpreterOnResult>
  off(): Promise<void>
}

export class AudioRouteManager {
  private desired: RouteTarget = 'real'
  private current: RouteTarget = 'real'
  private chain: Promise<void> = Promise.resolve()
  private lastOn: InterpreterOnResult = { ok: false, realMicName: null }
  /** テスト観測用: 実際にヘルパーを叩いた回数(合流の検証) */
  deviceOps = 0

  constructor(
    private readonly ops: RouteOps = { on: defaultOn, off: defaultOff },
    /** 1トランザクションの上限。ヘルパーのハングでキュー全体が死なないための砦(R10) */
    private readonly opTimeoutMs = 5_000
  ) {}

  /** BH16経路を要求し、適用結果(実マイク名など)を返す。 */
  async enter(): Promise<InterpreterOnResult> {
    this.desired = 'bh16'
    await this.schedule()
    if (this.current === 'bh16') return this.lastOn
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
    if (this.desired === 'bh16') {
      this.deviceOps++
      try {
        this.lastOn = await withTimeout(this.ops.on(), this.opTimeoutMs)
      } catch (err) {
        // タイムアウト後に実オペが完了しデバイス状態が乖離しても、次のdesired適用が是正する
        this.lastOn = { ok: false, realMicName: null, reason: (err as Error).message }
      }
      this.current = this.lastOn.ok ? 'bh16' : 'real'
    } else {
      this.deviceOps++
      try {
        await withTimeout(this.ops.off(), this.opTimeoutMs)
      } catch {
        // 復元失敗でもチェーンを止めない(次のexitで再試行される)
      }
      this.current = 'real'
    }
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
