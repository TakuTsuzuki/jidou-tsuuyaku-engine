/**
 * ghost OS — 既定入力経路の試験台(設計 [AUDIO-ROUTE-RECONCILER-2026-09-18] §1)。
 *
 * **fake の境界は `RouteOps` ではなく、その下の execFile / ファイル / 時計に置く。**
 * `RouteOps.on/off` を「正しい ON/OFF」に差し替えると、`interpreterOff()` の早期 return や
 * journal 削除の欠陥を試験台が肩代わりして直してしまい、実地の事故が見えなくなる
 * (現行 `tests/audioRoute.test.ts` がこの形で P1〜P3 を通していた)。
 *
 * ghost が分離して持つもの(`settleAt` 一つでは足りない):
 *   - OS の設定が成立する時刻     appliesAt
 *   - helper が応答する時刻       respondsAt
 *   - helper プロセスが終端する時刻 exitsAt
 *   - 応答の成否                  reportOk
 *   - 実際に設定されるか          appliesAt !== null
 *
 * これで「設定済みなのに応答が遅い」「失敗応答なのに設定済み」「呼出し側 timeout 後も helper 生存」
 * を区別できる。検査は ghost の**履歴**と呼出し側へ返した結果に対して行い、内部カウンタは見ない。
 */
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { vi } from 'vitest'

export type UID = string

export interface GhostDevice {
  uid: UID
  name: string
  inputs: number
  outputs: number
}

export interface GhostOperation {
  id: number
  target: UID
  issuedAt: number
  /** OS の既定入力が実際に変わる時刻。null = 応答はするが設定はされない */
  appliesAt: number | null
  /** helper プロセスが呼出し側へ応答する時刻 */
  respondsAt: number
  /** helper プロセスが終端する時刻(応答より後になりうる) */
  exitsAt: number
  reportOk: boolean
  applied: boolean
  responded: boolean
  exited: boolean
}

/** 次に発行される set-default-input の振る舞い。1 回分だけ効く */
export interface NextSetBehavior {
  appliesAfterMs?: number | null
  respondsAfterMs?: number
  exitsAfterMs?: number
  reportOk?: boolean
}

export interface GhostEventLog {
  at: number
  kind: 'set-issued' | 'set-applied' | 'set-responded' | 'set-exited' | 'external-write' | 'observe' | 'holder' | 'unexpected-command'
  detail: string
}

const DEFAULT_APPLY_MS = 1
const DEFAULT_RESPOND_MS = 2
const DEFAULT_EXIT_MS = 2

export const PHYSICAL: GhostDevice = { uid: 'P', name: 'MacBook Pro Microphone', inputs: 1, outputs: 0 }
export const OTHER_PHYSICAL: GhostDevice = { uid: 'Q', name: 'Shure MV7', inputs: 1, outputs: 0 }
export const NINJA: GhostDevice = { uid: 'NinjaMic16ch_UID', name: 'NinjaMic 16ch', inputs: 16, outputs: 16 }
export const OTHER_VIRTUAL: GhostDevice = { uid: 'X', name: 'Microsoft Teams Audio', inputs: 1, outputs: 1 }
export const SPEAKER: GhostDevice = { uid: 'S', name: 'MacBook Pro Speakers', inputs: 0, outputs: 2 }

export class Ghost {
  now = 0
  defaultInput: UID | null = PHYSICAL.uid
  /** 出力は通訳で触ってはならない(CORE-3)。全シナリオで不変を検査する */
  /** 製品は既定出力を変えない(CORE-3)。変えたら set-default-output として log に残り、この値も動く */
  defaultOutput: UID = SPEAKER.uid
  devices: GhostDevice[] = [SPEAKER, PHYSICAL, NINJA]
  /** プロセス再起動をまたいで残る、実際のファイル内容 */
  journalFile: string | null = null
  /** rename 前の一時ファイル */
  journalTemp: string | null = null
  /** journal 書き込み・削除を失敗させる */
  journalWriteFails = false
  journalUnlinkFails = false
  /** 観測(status)を失敗させる */
  observeFails = false
  /** 設定が成立した直後に外部が奪い返す回数(BT の HFP 再ネゴ、他アプリのマイクテスト) */
  stealAfterApply = 0
  stealTarget: UID = PHYSICAL.uid
  operations: GhostOperation[] = []
  log: GhostEventLog[] = []
  /** 既定入力の全履歴(「一度戻ってからまた奪われた」を検出するため) */
  inputHistory: Array<{ at: number; uid: UID | null; by: string }> = []
  lease: { nonce: string | null; expiresAt: number | null } = { nonce: null, expiresAt: null }
  holders: GhostHolder[] = []
  holdBehavior: 'held' | 'busy' | 'unsupported' | 'failed' = 'held'
  holdDelayMs = 1
  /**
   * SIGKILL された set が、その後 CoreAudio 内で成立しうる(同期呼び出しの途中で殺した場合。Astra P1-5)。
   * 既定 false は「殺したら成立しない」という旧試験台の仮定
   */
  killedSetsMayLand = false
  /** 観測(status)helper の応答遅延。0 なら microtask で即応答(旧挙動) */
  statusDelayMs = 0
  /** 実装と同じ: 保持者は 2 s ごとに renew し、TTL は 10 s */
  readonly leaseTtlMs = 10_000
  readonly leaseRenewMs = 2_000
  pendingStatus: Array<{ at: number; fire: () => void }> = []
  private setQueue: NextSetBehavior[] = []
  private nextId = 1

  constructor() {
    this.inputHistory.push({ at: 0, uid: this.defaultInput, by: 'initial' })
  }

  /** 次の 1 回の set-default-input の振る舞いを決める */
  planNextSet(behavior: NextSetBehavior): void {
    this.setQueue = [behavior]
  }

  /** 以降の set-default-input の振る舞いを順に決める(2 回目の再適用だけ遅らせる等) */
  planSets(behaviors: NextSetBehavior[]): void {
    this.setQueue = [...behaviors]
  }

  /** 外部 writer(Bluetooth・他アプリ・利用者のシステム設定操作)による奪取 */
  externalWrite(uid: UID | null, by = 'external'): void {
    this.defaultInput = uid
    this.inputHistory.push({ at: this.now, uid, by })
    this.log.push({ at: this.now, kind: 'external-write', detail: `${by} -> ${uid}` })
  }

  /** 未終端(まだ OS を変えうる、またはプロセスが生きている)操作 */
  liveOperations(): GhostOperation[] {
    return this.operations.filter((op) => !op.exited || (!op.applied && op.appliesAt !== null))
  }

  currentDevice(): GhostDevice | undefined {
    return this.devices.find((d) => d.uid === this.defaultInput)
  }

  /** 物理入力が既定になっているか(= 相手に生声が届く状態) */
  onPhysicalInput(): boolean {
    const d = this.currentDevice()
    return !!d && d.inputs > 0 && d.uid !== NINJA.uid && d.uid !== OTHER_VIRTUAL.uid
  }

  onVirtualMic(): boolean {
    return this.defaultInput === NINJA.uid
  }

  eligibilityInput(): boolean {
    return this.lease.nonce !== null && this.lease.expiresAt !== null && this.now < this.lease.expiresAt
  }

  seedLease(nonce: string): void {
    this.lease = { nonce, expiresAt: this.now + 10_000 }
  }

  releaseSeededLease(): void {
    this.lease = { nonce: null, expiresAt: null }
  }

  private due(): number | null {
    let next: number | null = null
    for (const op of this.operations) {
      for (const t of [op.applied || op.appliesAt === null ? null : op.appliesAt,
        op.responded ? null : op.respondsAt, op.exited ? null : op.exitsAt]) {
        if (t !== null && (next === null || t < next)) next = t
      }
    }
    for (const holder of this.holders) {
      if (!holder.acquired && !holder.exited && (next === null || holder.acquireAt < next)) next = holder.acquireAt
      const renew = holder.nextRenewAt()
      if (renew !== null && (next === null || renew < next)) next = renew
    }
    for (const status of this.pendingStatus) if (next === null || status.at < next) next = status.at
    return next
  }

  private fireDue(): void {
    for (const holder of this.holders) holder.fireDue()
    const due = this.pendingStatus.filter((status) => status.at <= this.now)
    this.pendingStatus = this.pendingStatus.filter((status) => status.at > this.now)
    for (const status of due) status.fire()
    for (const op of this.operations) {
      if (!op.applied && op.appliesAt !== null && op.appliesAt <= this.now) {
        op.applied = true
        const eligible = op.target !== NINJA.uid || this.eligibilityInput()
        if (eligible) {
          this.defaultInput = op.target
          this.inputHistory.push({ at: this.now, uid: op.target, by: `op#${op.id}` })
        }
        this.log.push({ at: this.now, kind: 'set-applied', detail: `op#${op.id} -> ${op.target}${eligible ? '' : ' (ineligible no-op)'}` })
        if (this.stealAfterApply > 0 && op.target === NINJA.uid) {
          this.stealAfterApply -= 1
          this.externalWrite(this.stealTarget, 'bluetooth-steal')
        }
      }
      if (!op.responded && op.respondsAt <= this.now) {
        op.responded = true
        this.log.push({ at: this.now, kind: 'set-responded', detail: `op#${op.id} ok=${op.reportOk}` })
        op.resolve?.()
      }
      if (!op.exited && op.exitsAt <= this.now) {
        op.exited = true
        this.log.push({ at: this.now, kind: 'set-exited', detail: `op#${op.id}` })
        op.close?.()
      }
    }
  }

  /**
   * 時間を進める。ghost のイベントと main の timer を同じ時間軸で動かす。
   * イベント境界で刻むので「timeout の直前・直後」を作り分けられる。
   */
  async advance(ms: number): Promise<void> {
    const target = this.now + ms
    for (;;) {
      // 先に microtask を流す。時計を先に進めると、製品側がまだ発行していない helper 操作に
      // 未来の issuedAt が付き、「期限前に出した操作」を試験台が作れなくなる。
      await flush()
      this.fireDue()
      await flush()
      const next = this.due()
      if (next !== null && next <= target) {
        const delta = next - this.now
        this.now = next
        if (delta > 0) await vi.advanceTimersByTimeAsync(delta)
        continue
      }
      if (this.now < target) {
        const delta = target - this.now
        this.now = target
        await vi.advanceTimersByTimeAsync(delta)
        await flush()
        this.fireDue()
        await flush()
        const again = this.due()
        if (again !== null && again <= target) continue
      }
      return
    }
  }

  /** main プロセスの異常終了。journal と生存 helper は残り、timer は消える */
  crashMain(): void {
    this.log.push({ at: this.now, kind: 'external-write', detail: 'main crashed' })
    // main が死ぬと保持者の stdin の書込み端が閉じる(eof() を直接呼ばない。実装の EOF 検知を通す)
    for (const holder of this.holders) if (!holder.exited) holder.stdin.end()
    vi.clearAllTimers()
  }

  // --- 以下は execFile / fs の fake が使う ---

  statusJson(): string {
    return JSON.stringify({
      defaultInput: this.defaultInput ?? '',
      defaultOutput: this.defaultOutput,
      devices: this.devices
    })
  }

  issueSet(target: UID): GhostOperation & { resolve?: () => void } {
    const b = this.setQueue.shift() ?? {}
    const op: GhostOperation & { resolve?: () => void } = {
      id: this.nextId++,
      target,
      issuedAt: this.now,
      appliesAt: b.appliesAfterMs === null ? null : this.now + (b.appliesAfterMs ?? DEFAULT_APPLY_MS),
      respondsAt: this.now + (b.respondsAfterMs ?? DEFAULT_RESPOND_MS),
      exitsAt: this.now + (b.exitsAfterMs ?? b.respondsAfterMs ?? DEFAULT_EXIT_MS),
      reportOk: b.reportOk ?? true,
      applied: false,
      responded: false,
      exited: false
    }
    this.operations.push(op)
    this.log.push({ at: this.now, kind: 'set-issued', detail: `op#${op.id} -> ${target}` })
    return op
  }
}

export class GhostHolder extends EventEmitter {
  readonly stdin = new PassThrough()
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  killed = false
  held = false
  releaseSent = false
  exited = false
  private input = ''
  private readonly nonce: string
  readonly acquireAt: number
  acquired = false
  /** 実装と同じく stdin は 1 行だけ読む。release 以外(EOF 含む)は EOF 扱い */
  private stdinDecided = false
  private lastRenewAt: number | null = null
  /** renew を止める(実装の renew ループが壊れた状態を作る) */
  renewBroken = false

  constructor(readonly ghost: Ghost, readonly restoreUID: UID) {
    super()
    this.nonce = `holder-${ghost.holders.length + 1}`
    this.acquireAt = ghost.now + ghost.holdDelayMs
    this.stdin.setEncoding('utf8')
    this.stdin.on('data', (chunk: string) => {
      this.input += chunk
      while (this.input.includes('\n')) {
        const at = this.input.indexOf('\n')
        const line = this.input.slice(0, at)
        this.input = this.input.slice(at + 1)
        if (this.stdinDecided) continue
        this.stdinDecided = true
        if (line === 'release') this.release()
        else this.eof()
      }
    })
    // 書込み端が閉じた = 実装の readLine() が nil を返す = EOF 復元経路
    this.stdin.on('end', () => {
      if (this.stdinDecided) return
      this.stdinDecided = true
      this.eof()
    })
  }

  fireDue(): void {
    if (!this.acquired && this.acquireAt <= this.ghost.now) {
      this.acquired = true
      this.acquire()
    }
    const renew = this.nextRenewAt()
    if (renew !== null && renew <= this.ghost.now) this.renew()
  }

  /** 次に renew する時刻。held 中だけ */
  nextRenewAt(): number | null {
    if (!this.held || this.exited || this.releaseSent || this.renewBroken || this.lastRenewAt === null) return null
    return this.lastRenewAt + this.ghost.leaseRenewMs
  }

  private renew(): void {
    this.lastRenewAt = this.ghost.now
    if (this.ghost.lease.nonce !== this.nonce || (this.ghost.lease.expiresAt ?? 0) <= this.ghost.now) {
      // 実装: renew 失敗 → lost(リースは返さない)、exit 3
      this.event('lost')
      this.close(3)
      return
    }
    this.ghost.lease = { nonce: this.nonce, expiresAt: this.ghost.now + this.ghost.leaseTtlMs }
  }

  private event(event: string, extra: Record<string, unknown> = {}): void {
    this.ghost.log.push({ at: this.ghost.now, kind: 'holder', detail: event })
    this.stdout.write(`${JSON.stringify({ event, ...extra })}\n`)
  }

  private acquire(): void {
    if (this.exited) return
    const behavior = this.ghost.holdBehavior
    if (behavior === 'unsupported') { this.event('unsupported'); this.close(2); return }
    if (behavior === 'failed') { this.event('failed', { reason: 'synthetic' }); this.close(2); return }
    if (behavior === 'busy' || this.ghost.eligibilityInput()) { this.event('busy'); this.close(2); return }
    this.held = true
    this.ghost.lease = { nonce: this.nonce, expiresAt: this.ghost.now + this.ghost.leaseTtlMs }
    this.lastRenewAt = this.ghost.now
    this.event('held')
  }

  private release(): void {
    if (this.exited || this.releaseSent) return
    this.releaseSent = true
    if (this.ghost.lease.nonce === this.nonce) this.ghost.lease = { nonce: null, expiresAt: null }
    this.event('released')
    this.close(0)
  }

  /** 実装の EOF 経路: 既定入力が NinjaMic のときだけ restoreUID へ戻し、必ずリースを返す */
  eof(): void {
    if (this.exited || this.releaseSent) return
    this.releaseSent = true // 以後の release 行は無視(実装は 1 行しか読まない)
    const done = (event: string, extra: Record<string, unknown> = {}): void => {
      if (this.ghost.lease.nonce === this.nonce) this.ghost.lease = { nonce: null, expiresAt: null }
      this.event(event, extra)
      this.close(0)
    }
    if (this.ghost.defaultInput !== NINJA.uid) return done('restore-skipped', { reason: 'not-ninja' })
    const restore = this.ghost.devices.find((device) => device.uid === this.restoreUID)
    if (!restore) return done('restore-skipped', { reason: 'restore-missing' })
    if (restore.inputs <= 0) return done('restore-skipped', { reason: 'restore-not-input' })
    this.ghost.externalWrite(restore.uid, 'holder-restore')
    if (this.ghost.defaultInput !== restore.uid) return done('restore-skipped', { reason: 'restore-failed' })
    done('restored', { input: restore.uid })
  }

  crash(): void {
    this.close(3)
  }

  kill(): boolean {
    this.killed = true
    this.crash()
    return true
  }

  private close(code: number): void {
    if (this.exited) return
    this.exited = true
    this.stdout.end()
    this.stderr.end()
    queueMicrotask(() => this.emit('close', code, null))
  }
}

declare module './ghostAudioOs' {
  interface GhostOperation {
    resolve?: () => void
    close?: () => void
  }
}

/**
 * helper の子プロセス。**応答(callback)とプロセス終了(close)は別のイベント**として扱う。
 * 実装が close まで待つ契約なので、試験台もそこを分けないと検査にならない。
 */
class GhostChild extends EventEmitter {
  killed = false
  kill(): boolean {
    this.killed = true
    return true
  }
}

export const flush = async (): Promise<void> => {
  for (let i = 0; i < 40; i++) await Promise.resolve()
}

/**
 * `node:child_process` の execFile を ghost へ差し替える。
 * audio-setup helper の `status` / `set-default-input` / `running` / `input-readers` を模擬する。
 */
export function ghostExecFile(get: () => Ghost) {
  return (file: string, args: readonly string[], ...rest: unknown[]): unknown => {
    const ghost = get()
    const child = new GhostChild()
    // 生の execFile 規約 (error, stdout, stderr)。promisify の独自 symbol は通らないので
    // 呼び出し側が生 callback を使うことを前提にする。
    const callback = rest.at(-1) as (error: Error | null, stdout?: string, stderr?: string) => void
    const done = (stdout: string): void => callback(null, stdout, '')
    const readOnly = (body: () => void): unknown => {
      queueMicrotask(() => { body(); child.emit('close', 0) })
      return child
    }
    if (!file.endsWith('/audio-setup')) {
      ghost.log.push({ at: ghost.now, kind: 'unexpected-command', detail: `${file} ${args.join(' ')}` })
      return readOnly(() => callback(new Error(`ghost: unexpected helper ${file}`)))
    }
    const [command] = args
    if (command === 'set-default-output') {
      // 監査 2026-09-24(B1): 旧 ghost はこのコマンドを記録せずエラーにしたので、T37 は常に成立していた
      ghost.log.push({ at: ghost.now, kind: 'unexpected-command', detail: `set-default-output ${args[1] ?? ''}` })
      if (args[1]) ghost.defaultOutput = args[1]
      return readOnly(() => done(JSON.stringify({ ok: true, error: null })))
    }
    if (command === 'status') {
      const respond = (): void => {
        if (child.killed) return
        ghost.log.push({ at: ghost.now, kind: 'observe', detail: `defaultInput=${ghost.defaultInput}` })
        if (ghost.observeFails) callback(new Error('ghost: observation failed'))
        else done(ghost.statusJson())
        child.emit('close', 0)
      }
      if (ghost.statusDelayMs <= 0) return readOnly(respond)
      // 遅延応答。SIGKILL されたら応答せずプロセスだけ終わる(実装は killed_unsettled を返す)
      const originalKill = child.kill.bind(child)
      child.kill = (): boolean => {
        const first = !child.killed
        originalKill()
        if (first) {
          ghost.log.push({ at: ghost.now, kind: 'observe', detail: 'status killed' })
          queueMicrotask(() => {
            callback(Object.assign(new Error('ghost: killed'), { killed: true, signal: 'SIGKILL' }))
            child.emit('close', null, 'SIGKILL')
          })
        }
        return true
      }
      ghost.pendingStatus.push({ at: ghost.now + ghost.statusDelayMs, fire: () => respond() })
      return child
    }
    if (command === 'running') return readOnly(() => done(JSON.stringify({ ok: true, running: ghost.onVirtualMic() })))
    if (command === 'input-readers') return readOnly(() => done(JSON.stringify({ ok: true, readers: 0, pids: [] })))
    if (command === 'set-default-input') {
      const op = ghost.issueSet(args[1])
      op.resolve = () => {
        if (child.killed) return
        if (op.reportOk) done(JSON.stringify({ ok: true, error: null }))
        else callback(new Error(`ghost: set-default-input failed (op#${op.id})`))
      }
      op.close = () => child.emit('close', 0)
      // SIGKILL は応答を伴わずプロセスだけを終わらせる。設定が成立したかは appliesAt が決める
      const originalKill = child.kill.bind(child)
      child.kill = (): boolean => {
        const first = !child.killed
        originalKill()
        if (first) {
          // SIGKILL は同期呼び出しの前後どちらでも起きうる。まだ成立していなければ
          // この操作はもう OS を変えられない(プロセスが消えるため)。
          if (!op.applied && !ghost.killedSetsMayLand) {
            op.appliesAt = null
            op.exited = true
            ghost.log.push({ at: ghost.now, kind: 'set-exited', detail: `op#${op.id} killed before apply` })
          } else if (!op.applied) {
            op.exited = true // プロセスは消えるが、副作用は appliesAt に後着する
            ghost.log.push({ at: ghost.now, kind: 'set-exited', detail: `op#${op.id} killed, may still land` })
          }
          queueMicrotask(() => {
            callback(Object.assign(new Error('ghost: killed'), { killed: true, signal: 'SIGKILL' }))
            child.emit('close', null, 'SIGKILL')
          })
        }
        return true
      }
      return child
    }
    ghost.log.push({ at: ghost.now, kind: 'unexpected-command', detail: args.join(' ') })
    return readOnly(() => callback(new Error(`ghost: unexpected command ${String(command)}`)))
  }
}

/** `audio-setup hold` だけを長寿命 child として模擬する。 */
export function ghostSpawn(get: () => Ghost) {
  return (file: string, args: readonly string[]): GhostHolder => {
    if (!file.endsWith('/audio-setup') || args[0] !== 'hold' || !args[1]) {
      throw new Error(`ghost: unexpected spawn ${file} ${args.join(' ')}`)
    }
    const ghost = get()
    const holder = new GhostHolder(ghost, args[1])
    ghost.holders.push(holder)
    return holder
  }
}

/** userData 配下の journal だけを ghost の 1 変数へ写す(プロセス再起動をまたぐ) */
/** userData 配下の journal だけを ghost の 1 変数へ写す(プロセス再起動をまたぐ) */
export function ghostFs(get: () => Ghost, real: typeof import('node:fs')) {
  const isJournal = (p: unknown): boolean => typeof p === 'string' && p.endsWith('audio-state.json')
  const isTemp = (p: unknown): boolean => typeof p === 'string' && p.endsWith('audio-state.json.tmp')
  const enoent = (message: string): NodeJS.ErrnoException =>
    Object.assign(new Error(message), { code: 'ENOENT' })
  const delegate = (name: keyof typeof real) => real[name] as never as (...a: unknown[]) => unknown
  return {
    ...real,
    existsSync: (p: string) => (isJournal(p) ? get().journalFile !== null : real.existsSync(p)),
    statSync: (p: string) => (isJournal(p) ? ({ mode: 0o644 } as never) : real.statSync(p)),
    readFileSync: (p: string, ...rest: unknown[]) => {
      if (isTemp(p)) {
        if (get().journalTemp === null) throw enoent('ghost journal temp absent')
        return get().journalTemp
      }
      if (!isJournal(p)) return delegate('readFileSync')(p, ...rest)
      if (get().journalFile === null) throw enoent('ghost journal absent')
      return get().journalFile
    },
    writeFileSync: (p: string, data: unknown, ...rest: unknown[]) => {
      if (!isJournal(p) && !isTemp(p)) return delegate('writeFileSync')(p, data, ...rest)
      if (get().journalWriteFails) throw Object.assign(new Error('EACCES: ghost journal write failed'), { code: 'EACCES' })
      if (isTemp(p)) get().journalTemp = String(data)
      else get().journalFile = String(data)
      return undefined
    },
    renameSync: (from: string, to: string) => {
      if (!isTemp(from) || !isJournal(to)) return real.renameSync(from, to)
      const ghost = get()
      if (ghost.journalTemp === null) throw enoent('ghost journal temp absent')
      ghost.journalFile = ghost.journalTemp
      ghost.journalTemp = null
      return undefined
    },
    unlinkSync: (p: string) => {
      if (isTemp(p)) { get().journalTemp = null; return undefined }
      if (!isJournal(p)) return real.unlinkSync(p)
      if (get().journalUnlinkFails) throw Object.assign(new Error('EPERM: ghost journal unlink failed'), { code: 'EPERM' })
      if (get().journalFile === null) throw enoent('ghost journal absent')
      get().journalFile = null
      return undefined
    },
    mkdirSync: (p: string, ...rest: unknown[]) => (isJournal(p) ? undefined : delegate('mkdirSync')(p, ...rest))
  }
}
