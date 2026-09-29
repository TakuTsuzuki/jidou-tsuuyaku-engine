import type { CaptureReader } from '../shared/interpreterPath'
import { isNotACallApp, MEETING_APPS, meetingAppFor, type MeetingApp } from '../shared/meetingApps'
import { uiText } from '../shared/uiLanguage'
import type { UiLanguage } from '../shared/types'

/**
 * S75-3/4: 通話が始まったら「会議が始まっていませんか? 議事録を取りますか?」と聞く(owner 2026-09-28)。
 * 合図は「同じプロセスがマイク入力と音声出力を同時に使っている」状態が 10 秒続くこと(自分が話し、相手の声が鳴る通話の形)。
 * アプリは問わない(Brave 上の Teams のように、利用者が登録していない経路でも会議は始まる)。音声の中身は聞かない
 * (中身を聞くにはマイクを常時開くことになり、録音インジケーターが常時点く)。観測は S6-14 v3 と同じ `capture-readers`。
 *
 * 問いと操作は S75-1/2(予定の開始時)と同じ: 押したら会議(議事録)を始める。同じ通話には一度だけ聞き、
 * 録音中(停止処理中)に始まった通話は聞かない。録音を止めた後も同じ通話が続く間は聞き直さない。
 */
export const CALL_PROMPT_INTERVAL_MS = 5_000
/** 通話とみなすまで続く時間。Siri の応答・確認音のような短い同時使用を除く */
export const CALL_SUSTAIN_MS = 10_000
/** 聞いた後、通話が終わったとみなすまでの途切れ。ミュート・デバイス切替で入力 IO が一瞬止まっても同じ通話として扱う */
export const CALL_END_GRACE_MS = 60_000

export interface CallCandidate {
  /** 同じ通話を束ねる鍵。表のアプリは ID、それ以外は bundle ID(無ければ PID) */
  key: string
  /** 表で名前が引けたアプリだけ。表に無いアプリの名前(観測した生の文字列)は画面へ出さない */
  app: MeetingApp | null
}

/** 通話の形: 入力と出力を両方 IO 中 */
function isCallShaped(reader: CaptureReader): boolean {
  return reader.output && reader.inputs.length > 0
}

/**
 * 自分のプロセス木(`ps`)が判定に要るか。除外は通話の形の読み手にしか効かないので、それが居なければ要らない
 * (監査 2026-09-29 N5: 待機中も 5 秒ごとに ps を起動していた)
 */
export function needsOwnProcessTree(readers: readonly CaptureReader[]): boolean {
  return readers.some(isCallShaped)
}

/** 通話中の候補: 自分のプロセス木と音声入力アプリを除き、入力と出力を両方 IO 中のプロセス。表のアプリを先に */
export function callCandidates(readers: readonly CaptureReader[], selfPids: readonly number[]): CallCandidate[] {
  const self = new Set(selfPids)
  const byKey = new Map<string, CallCandidate>()
  for (const reader of readers) {
    if (self.has(reader.pid) || !isCallShaped(reader) || isNotACallApp(reader.bundleId)) continue
    const app = meetingAppFor(reader.bundleId)
    const key = app?.id ?? (reader.bundleId || `pid:${reader.pid}`)
    if (!byKey.has(key)) byKey.set(key, { key, app })
  }
  const rank = (call: CallCandidate): number => call.app ? MEETING_APPS.indexOf(call.app) : MEETING_APPS.length
  return [...byKey.values()].sort((a, b) => rank(a) - rank(b))
}

export interface MinutesQuestionText {
  title: string
  body: string
}

/** S75-1: 予定の開始時の問い */
export function calendarPromptText(language: UiLanguage, eventTitle: string): MinutesQuestionText {
  return {
    title: uiText(language, '会議が始まっていませんか?', 'Has a meeting started?'),
    body: uiText(language, '予定「{title}」の時間です。議事録を取りますか?', 'It’s time for “{title}”. Take minutes?', { title: eventTitle })
  }
}

/** S75-3: 通話の始まりの問い。予定の時間帯なら予定名、表のアプリならアプリ名を添える */
export function callPromptText(language: UiLanguage, call: { app: MeetingApp | null; eventTitle: string | null }): MinutesQuestionText {
  const title = uiText(language, '会議が始まっていませんか?', 'Has a meeting started?')
  const { app, eventTitle } = call
  if (eventTitle !== null && app) {
    return { title, body: uiText(language, '「{title}」の時間に、{app}で通話が始まりました。議事録を取りますか?', 'A call started in {app} during “{title}”. Take minutes?', { title: eventTitle, app: app.name }) }
  }
  if (eventTitle !== null) {
    return { title, body: uiText(language, '「{title}」の時間に、通話が始まりました。議事録を取りますか?', 'A call started during “{title}”. Take minutes?', { title: eventTitle }) }
  }
  if (app) {
    return { title, body: uiText(language, '{app}でマイクと音声出力が使われています。議事録を取りますか?', '{app} is using the microphone and speaker. Take minutes?', { app: app.name }) }
  }
  return { title, body: uiText(language, 'マイクと音声出力を同時に使っているアプリがあります。議事録を取りますか?', 'An app is using the microphone and speaker at the same time. Take minutes?') }
}

export interface MeetingCallPromptPorts {
  enabled(): boolean
  listening(): boolean
  /** null = 観測できない(macOS 14 未満・旧 helper・helper 失敗) */
  observe(): Promise<{ readers: readonly CaptureReader[]; selfPids: readonly number[] } | null>
  /** 今が会議らしい予定の時間帯ならその題名(カレンダー連携 OFF・許可なしは null) */
  currentEvent(): Promise<string | null>
  ask(call: { app: MeetingApp | null; eventTitle: string | null }, accept: () => void): void
  startMinutes(): Promise<unknown>
  now(): number
}

interface CallState {
  firstSeen: number
  lastSeen: number
  /** 聞いた、または録音中に観測した(この通話では聞かない) */
  settled: boolean
}

export class MeetingCallPrompt {
  private readonly calls = new Map<string, CallState>()
  private timer: ReturnType<typeof setInterval> | null = null
  private running = false

  constructor(private readonly ports: MeetingCallPromptPorts, private readonly intervalMs = CALL_PROMPT_INTERVAL_MS) {}

  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => { void this.tick() }, this.intervalMs)
    void this.tick()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  async tick(): Promise<void> {
    if (this.running) return
    if (!this.ports.enabled()) {
      this.calls.clear()
      return
    }
    this.running = true
    try {
      const observed = await this.ports.observe()
      if (!observed) return
      const now = this.ports.now()
      const present = callCandidates(observed.readers, observed.selfPids)
      const presentKeys = new Set(present.map((call) => call.key))
      for (const [key, state] of this.calls) {
        if (presentKeys.has(key)) continue
        // 聞く前の途切れは数え直す(続いた時間だけで判定する)。聞いた後は猶予の間だけ同じ通話として覚える
        if (!state.settled || now - state.lastSeen > CALL_END_GRACE_MS) this.calls.delete(key)
      }
      for (const call of present) {
        const state = this.calls.get(call.key)
        if (!state || now - state.lastSeen > CALL_END_GRACE_MS) this.calls.set(call.key, { firstSeen: now, lastSeen: now, settled: false })
        else state.lastSeen = now
      }
      if (this.ports.listening()) {
        for (const call of present) this.calls.get(call.key)!.settled = true
        return
      }
      const due = present.filter((call) => {
        const state = this.calls.get(call.key)!
        return !state.settled && now - state.firstSeen >= CALL_SUSTAIN_MS
      })
      if (due.length === 0) return
      for (const call of due) this.calls.get(call.key)!.settled = true
      const eventTitle = await this.ports.currentEvent().catch(() => null)
      if (this.ports.listening()) return
      this.ports.ask({ app: due[0].app, eventTitle }, () => {
        if (!this.ports.listening()) void this.ports.startMinutes()
      })
    } catch {
      // helper 失敗は次回に持ち越す。会議を妨げない
    } finally {
      this.running = false
    }
  }
}

/** 通知の最小面(Electron の Notification が満たす) */
export interface MinutesQuestionNotice {
  on(event: 'action' | 'click', listener: () => void): unknown
  show(): void
  close(): void
}

/**
 * S75-5: 会議の問いの通知は 1 枠。予定の開始(S75-1)と通話の始まり(S75-3)が共有し、
 * 新しい問いは前の未処理の問いを閉じて置き換える。`create` が null(通知不可)なら何もしない
 */
export function createMinutesQuestionSlot(
  create: (text: MinutesQuestionText) => MinutesQuestionNotice | null
): (text: MinutesQuestionText, accept: () => void) => void {
  let current: MinutesQuestionNotice | null = null
  return (text, accept) => {
    const notice = create(text)
    if (!notice) return
    current?.close()
    current = notice
    notice.on('action', accept)
    notice.on('click', accept)
    notice.show()
  }
}
