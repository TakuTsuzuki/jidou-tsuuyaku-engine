/**
 * 既定入力経路の効果 port(設計 §3)。5 つの効果を実行し、**終端を必ず回収する**。
 *
 * `Promise.race` で包み直さない。期限は呼び出し側が `cancel()` を 1 回呼ぶだけで、
 * `terminal` は最後まで待つ。`cancel()` を終端と扱わないことが C4 の修正そのもの。
 *
 * 終端の根拠: `scripts/audio-setup.swift` の `set-default-input` は
 * `AudioObjectSetPropertyData` の同期呼び出し → 出力 → 終了。よって
 * **プロセスが正常終了したなら CoreAudio への変更は終わっている**。
 * SIGKILL で同期呼び出しの途中を殺した場合だけ不明なので、そのときは終端を宣言しない。
 */
import { execFile, spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AudioStatus } from '../audioPlan'
import type { Effect, Journal, JournalRecord, OperationId, Outcome } from './model'


export interface RunningEffect {
  terminal: Promise<Outcome>
  /** 終端ではない。中止を要求するだけ */
  cancel(): void
}

export interface RoutePort {
  start(effect: Effect, context: { operationId: OperationId; deadline: number }): RunningEffect
  /**
   * 秩序ある終了(quit / テスト)。保持者の stdin を **release 無しで閉じる**。
   * OFF が先に通っていれば保持者は `restore-skipped(not-ninja)` で終わり、
   * OFF が通らずに終了した場合だけ保持者が EOF 復元を行う(main 死亡と同じ経路。二通り作らない)
   */
  dispose?(): void
}

export interface RoutePortDeps {
  helperPath: string
  journalPath: string
  now(): number
  /** 旧 main が起動した設定 helper が残っていないか。確認できないときは false */
  oldHelpersSettled?(): boolean
  /** helper を起動する前に 1 度だけ必要な準備(dev の swiftc リビルド) */
  prepare?(): Promise<void>
}

const isAudioStatus = (value: unknown): value is AudioStatus => {
  if (!value || typeof value !== 'object') return false
  const s = value as AudioStatus
  return typeof s.defaultInput === 'string' && typeof s.defaultOutput === 'string' &&
    Array.isArray(s.devices) && s.devices.every((d) => d && typeof d.uid === 'string' &&
      typeof d.name === 'string' && Number.isInteger(d.inputs) && Number.isInteger(d.outputs))
}

/** 保存形式の検証。旧 `{prevInput, realMicName}` は読み取り時だけ移行する */
export function parseJournal(raw: string): Exclude<Journal, { kind: 'unloaded' }> {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return { kind: 'corrupt', reason: 'audio_route_journal_unparsable' }
  }
  if (!value || typeof value !== 'object') return { kind: 'corrupt', reason: 'audio_route_journal_shape' }
  const record = value as Partial<JournalRecord> & { prevInput?: unknown; realMicName?: unknown }
  if (record.version === 1) {
    if (typeof record.id !== 'string' || typeof record.restoreUID !== 'string' ||
      typeof record.restoreName !== 'string' || record.restoreUID === '') {
      return { kind: 'corrupt', reason: 'audio_route_journal_fields' }
    }
    return { kind: 'open', record: record as JournalRecord }
  }
  // 旧形式。`prevInput: null` は有効な復元責務として採用しない
  if (typeof record.prevInput === 'string' && record.prevInput !== '') {
    return {
      kind: 'open',
      record: {
        version: 1,
        id: `legacy:${record.prevInput}`,
        restoreUID: record.prevInput,
        restoreName: typeof record.realMicName === 'string' ? record.realMicName : record.prevInput
      }
    }
  }
  return { kind: 'corrupt', reason: 'audio_route_journal_legacy_shape' }
}

const settled = (outcome: Outcome): RunningEffect => ({
  terminal: Promise.resolve(outcome),
  cancel: () => undefined
})

const failure = (reason: string): RunningEffect => settled({ kind: 'failed-terminal', reason })

export function createRoutePort(deps: RoutePortDeps): RoutePort {
  type HolderEvent = 'held' | 'busy' | 'unsupported' | 'failed' | 'lost' | 'released' | 'restored' | 'restore-skipped'
  interface HolderHandle {
    child: ChildProcessWithoutNullStreams
    releaseSent: boolean
    exited: boolean
    exitEvent: HolderEvent | null
    held: boolean
    firstEvent: Promise<HolderEvent>
  }
  let holder: HolderHandle | null = null
  /**
   * SIGKILL で中断した set の副作用は終端不明(Astra P1-5)。プロセスの close 後さらにこの猶予を
   * おいてから終端を返す(その間 Route は `uncertain` を公開し、次の観測は後着した書込みを拾う)
   */
  const KILLED_SETTLE_MS = 1_500

  const spawnHolder = (restoreUID: string): HolderHandle => {
    const child = spawn(deps.helperPath, ['hold', restoreUID], { stdio: ['pipe', 'pipe', 'pipe'] })
    // 保持者は main の寿命を延ばさない。main が終われば pipe が閉じ、保持者は EOF で自律的に片付く
    ;(child as { unref?: () => void }).unref?.()
    for (const stream of [child.stdin, child.stdout, child.stderr] as Array<{ unref?: () => void }>) stream.unref?.()
    let resolveFirst!: (event: HolderEvent) => void
    const handle: HolderHandle = {
      child, releaseSent: false, exited: false, exitEvent: null, held: false,
      firstEvent: new Promise<HolderEvent>((resolve) => { resolveFirst = resolve })
    }
    let buffer = ''
    let first = true
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      buffer += chunk
      for (;;) {
        const newline = buffer.indexOf('\n')
        if (newline < 0) break
        const line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        try {
          const event = (JSON.parse(line) as { event?: HolderEvent }).event
          if (!event) continue
          handle.exitEvent = event
          if (event === 'held') handle.held = true
          if (first) { first = false; resolveFirst(event) }
        } catch {
          if (first) { first = false; resolveFirst('failed') }
        }
      }
    })
    child.on('error', () => {
      handle.exitEvent = 'failed'
      if (first) { first = false; resolveFirst('failed') }
    })
    child.on('close', () => {
      handle.exited = true
      if (first) { first = false; resolveFirst('failed') }
    })
    return handle
  }

  /**
   * helper を 1 回動かし、**プロセスの close まで**待ってから終端を返す。
   * callback だけでは子プロセスの回収を保証できない。
   */
  const runHelper = (args: readonly string[], deadline: number, onStdout: (s: string) => Outcome): RunningEffect => {
    let child: ChildProcess | undefined
    let killed = false
    const spawn = (resolve: (outcome: Outcome) => void): void => {
      let response: { error: Error | null; stdout: string } | null = null
      const finish = (): void => {
        if (!response) return resolve({ kind: 'failed-terminal', reason: 'audio_route_helper_no_response' })
        if (killed) {
          // 同期呼び出しの途中で殺した可能性がある。終端を宣言せず、coreaudiod 側の完了を待ってから返す
          const timer = setTimeout(
            () => resolve({ kind: 'failed-terminal', reason: 'audio_route_helper_killed_unsettled' }),
            KILLED_SETTLE_MS
          )
          ;(timer as { unref?: () => void }).unref?.()
          return
        }
        if (response.error) {
          return resolve({ kind: 'failed-terminal', reason: response.error.message })
        }
        try {
          resolve(onStdout(response.stdout))
        } catch (error) {
          resolve({ kind: 'failed-terminal', reason: (error as Error).message })
        }
      }
      const remaining = Math.max(1, Math.round(deadline - deps.now()))
      child = execFile(
        deps.helperPath, [...args],
        { encoding: 'utf8', timeout: remaining, killSignal: 'SIGKILL' },
        (error, stdout) => { response = { error, stdout: String(stdout ?? '') } }
      )
      child.on('error', (error) => { response ??= { error, stdout: '' }; finish() })
      child.on('close', () => finish())
    }
    const terminal = new Promise<Outcome>((resolve) => {
      if (!deps.prepare) return spawn(resolve)
      void deps.prepare().then(
        () => (killed
          ? resolve({ kind: 'failed-terminal', reason: 'audio_route_helper_cancelled_before_spawn' })
          : spawn(resolve)),
        (error: unknown) => resolve({ kind: 'failed-terminal', reason: `audio_route_helper_prepare:${(error as Error).message}` })
      )
    })
    return {
      terminal,
      cancel: () => {
        if (killed) return
        killed = true
        // まだ spawn していなければ、prepare 後の起動を止めるだけ
        if (child && !child.killed) child.kill('SIGKILL')
      }
    }
  }

  const temporaryPath = `${deps.journalPath}.tmp`

  const enter = (effect: Extract<Effect, { kind: 'set-input'; purpose: 'enter' }>, deadline: number): RunningEffect => {
    let cancelled = false
    let cancelWait: (() => void) | null = null
    let setRun: RunningEffect | null = null
    const terminal = (async (): Promise<Outcome> => {
      try {
        if (deps.prepare) await deps.prepare()
      } catch (error) {
        return { kind: 'failed-terminal', reason: `audio_route_helper_prepare:${(error as Error).message}` }
      }
      if (cancelled) return { kind: 'failed-terminal', reason: 'audio_route_helper_cancelled_before_spawn' }
      // release 済み(終了中)の保持者は再利用しない。新しい有効リースを取ってから set する
      if (!holder || holder.exited || holder.releaseSent) holder = spawnHolder(effect.restoreUID)
      const active = holder
      let event: HolderEvent
      if (active.held && !active.exited) {
        event = 'held'
      } else {
        const remaining = Math.max(1, Math.round(deadline - deps.now()))
        event = await Promise.race([
          active.firstEvent,
          new Promise<HolderEvent>((resolve) => {
            const timer = setTimeout(() => resolve('failed'), remaining)
            timer.unref?.()
          }),
          new Promise<HolderEvent>((resolve) => { cancelWait = () => resolve('failed') })
        ])
      }
      cancelWait = null
      // held を確認できずに開始を諦めるときは、その保持者を必ず回収する。
      // 期限後に held が届いても、release を受けた保持者はリースを返して終わる(残留しない)
      const giveUp = (reason: string): Outcome => {
        abandonHolder(active)
        if (holder === active) holder = null
        return { kind: 'failed-terminal', reason }
      }
      if (cancelled) return giveUp('audio_route_helper_cancelled_before_lease')
      if (event === 'busy') return giveUp('audio_route_lease_busy')
      if (event === 'unsupported') return giveUp('audio_route_driver_outdated')
      if (event !== 'held') return giveUp('audio_route_lease_unavailable')
      setRun = runHelper(['set-default-input', effect.target], deadline, (stdout) => {
        const parsed = JSON.parse(stdout) as { ok?: unknown }
        if (parsed.ok !== true) throw new Error('audio_route_set_rejected')
        return { kind: 'set-terminal' }
      })
      return setRun.terminal
    })()
    return {
      terminal,
      cancel: () => {
        cancelled = true
        cancelWait?.()
        setRun?.cancel()
      }
    }
  }

  /** 保持者へ release を送り stdin を閉じる。保持者は EOF 復元を行わず、リースを返して終わる */
  const abandonHolder = (handle: HolderHandle | null): void => {
    if (!handle || handle.exited || handle.releaseSent) return
    handle.releaseSent = true
    handle.child.stdin.write('release\n')
    handle.child.stdin.end()
  }
  const releaseHolder = (): void => abandonHolder(holder)

  /** 観測に添える「自分のリースを持っているか」。model はこれが false なら active を名乗らない */
  const leaseHeld = (): boolean => !!holder && holder.held && !holder.exited && !holder.releaseSent

  return {
    dispose() {
      // release を送らない。OFF 済みなら保持者は not-ninja で終わり、未復元なら EOF 復元が働く
      if (!holder || holder.exited || holder.releaseSent) return
      holder.releaseSent = true
      holder.child.stdin.end()
    },
    start(effect, context) {
      switch (effect.kind) {
        case 'recover': {
          if (deps.oldHelpersSettled && !deps.oldHelpersSettled()) {
            return failure('audio_route_old_helper_unsettled')
          }
          let raw: string
          try {
            raw = readFileSync(deps.journalPath, 'utf8')
          } catch (error) {
            const code = (error as NodeJS.ErrnoException).code
            if (code === 'ENOENT') return settled({ kind: 'recovered', journal: { kind: 'absent' } })
            return failure(`audio_route_journal_unreadable:${code ?? 'unknown'}`)
          }
          return settled({ kind: 'recovered', journal: parseJournal(raw) })
        }

        case 'observe':
          if (holder?.exited && !holder.releaseSent) {
            holder = null
            return failure('audio_route_lease_lost')
          }
          return runHelper(['status'], context.deadline, (stdout) => {
            const parsed: unknown = JSON.parse(stdout)
            if (!isAudioStatus(parsed)) throw new Error('audio_route_status_shape')
            return { kind: 'observed', status: parsed, leaseHeld: leaseHeld() }
          })

        case 'save-journal':
          try {
            writeFileSync(temporaryPath, `${JSON.stringify(effect.record)}\n`)
            renameSync(temporaryPath, deps.journalPath)
            return settled({ kind: 'saved' })
          } catch (error) {
            return failure(`audio_route_journal_write:${(error as Error).message}`)
          }

        case 'set-input': {
          if (effect.purpose === 'enter') return enter(effect, context.deadline)
          const run = runHelper(['set-default-input', effect.target], context.deadline, (stdout) => {
            const parsed = JSON.parse(stdout) as { ok?: unknown }
            if (parsed.ok !== true) throw new Error('audio_route_set_rejected')
            return { kind: 'set-terminal' }
          })
          // ここでは release を送らない。復元は**観測で確認してから**(clear-journal で)リースを返す。
          // set の応答成功は観測ではなく、失敗時に release すると保持者の EOF 復元まで失う(Astra P1-4)
          return run
        }

        case 'clear-journal': {
          // 区間の終わり。既定入力が既に物理(外部切替後の OFF 等)で restore set が出ない経路でも、
          // 保持者はここで必ず回収する(release 無しに残ると資格 1 が TTL 更新で残り続ける)
          releaseHolder()
          // ID が違うなら他区間の責務。消さない
          try {
            const current = parseJournal(readFileSync(deps.journalPath, 'utf8'))
            if (current.kind === 'open' && current.record.id !== effect.journalId) {
              return failure('audio_route_journal_id_mismatch')
            }
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
              return failure(`audio_route_journal_unreadable:${(error as Error).message}`)
            }
            return settled({ kind: 'cleared' })
          }
          try {
            unlinkSync(deps.journalPath)
            return settled({ kind: 'cleared' })
          } catch (error) {
            const code = (error as NodeJS.ErrnoException).code
            if (code === 'ENOENT') return settled({ kind: 'cleared' })
            return failure(`audio_route_journal_unlink:${code ?? 'unknown'}`)
          }
        }
      }
    }
  }
}

export const defaultJournalPath = (userDataDir: string): string => join(userDataDir, 'audio-state.json')
