import { describe, expect, it, vi } from 'vitest'
import {
  CALL_END_GRACE_MS,
  CALL_PROMPT_INTERVAL_MS,
  CALL_SUSTAIN_MS,
  callCandidates,
  callPromptText,
  calendarPromptText,
  createMinutesQuestionSlot,
  MeetingCallPrompt,
  type MeetingCallPromptPorts, needsOwnProcessTree } from '../src/main/meetingCallPrompt'
import type { CaptureReader } from '../src/shared/interpreterPath'
import { isNotACallApp, meetingAppFor, meetingAppName } from '../src/shared/meetingApps'

const MIC = 'BuiltInMicrophoneDevice'
const reader = (bundleId: string, extra: Partial<CaptureReader> = {}): CaptureReader =>
  ({ pid: 100, bundleId, output: true, inputs: [MIC], ...extra })

describe('S75-3 通話の始まりを見分ける(マイク入力と音声出力を同じプロセスが同時に使う)', () => {
  it('入力と出力を両方 IO 中のプロセスを通話の候補にする。表に無いアプリも数え、名前は表のアプリだけ出す', () => {
    const keys = (readers: CaptureReader[], selfPids: number[] = []) =>
      callCandidates(readers, selfPids).map((call) => [call.key, call.app?.name ?? null])
    expect(keys([reader('us.zoom.xos')])).toEqual([['zoom', 'Zoom']])
    // 実測(2026-09-28 OWNER 端末): Brave 上の Teams 会議で com.brave.Browser.helper が内蔵マイク+出力を使い続けた
    expect(keys([reader('com.brave.Browser.helper')])).toEqual([['brave', 'Brave']])
    expect(keys([reader('com.example.newcallapp')])).toEqual([['com.example.newcallapp', null]])
    // bundle ID の無いプロセス(システムの通話処理など)も数える
    expect(keys([reader('', { pid: 321 })])).toEqual([['pid:321', null]])
    // 出力を使わない読み手(ディクテーション・入力メーター)は通話ではない
    expect(keys([reader('us.zoom.xos', { output: false })])).toEqual([])
    // 表のアプリを先に、同じアプリの複数プロセスは 1 件
    expect(keys([reader('com.example.other', { pid: 1 }), reader('com.microsoft.teams2.modulehost', { pid: 2 }), reader('com.microsoft.teams2', { pid: 3 })]))
      .toEqual([['teams', 'Microsoft Teams'], ['com.example.other', null]])
  })

  it('自分のプロセス木・音声入力アプリ(Aqua Voice)・このアプリの別の導入物は数えない', () => {
    expect(callCandidates([reader('com.github.Electron', { pid: 42 })], [42])).toEqual([])
    // 実測(2026-09-28 OWNER 端末): Aqua Voice の取り込みは同梱の AquaMacOSBridge が行い、出力 IO は無い。出力があっても数えない
    expect(callCandidates([reader('aquavoice.macOSBridge', { output: true }), reader('com.electron.aqua-voice'), reader('com.electron.aqua-voice.helper', { pid: 101 })], [])).toEqual([])
    expect(callCandidates([reader('com.takutsuzuki.jido-tsuyaku-kun'), reader('com.takutsuzuki.jido-tsuyaku.stt-apple', { pid: 102 }), reader('jp.epistra.jido-tsuyaku-kun', { pid: 103 })], [])).toEqual([])
    expect(isNotACallApp('com.electron.aqua-voice-evil')).toBe(false)
    expect(meetingAppFor('com.microsoft.teams2evil')).toBeNull()
    expect(meetingAppName('com.apple.WebKit.GPU')).toBe('Safari')
  })

  it('文面は「会議が始まっていませんか?」。予定の時間帯なら予定名、表のアプリならアプリ名を添える', () => {
    const zoom = meetingAppFor('us.zoom.xos')
    expect(callPromptText('ja', { app: zoom, eventTitle: '週次定例' })).toEqual({
      title: '会議が始まっていませんか?', body: '「週次定例」の時間に、Zoomで通話が始まりました。議事録を取りますか?'
    })
    expect(callPromptText('ja', { app: zoom, eventTitle: null }).body).toBe('Zoomでマイクと音声出力が使われています。議事録を取りますか?')
    expect(callPromptText('ja', { app: null, eventTitle: '週次定例' }).body).toBe('「週次定例」の時間に、通話が始まりました。議事録を取りますか?')
    expect(callPromptText('ja', { app: null, eventTitle: null }).body).toBe('マイクと音声出力を同時に使っているアプリがあります。議事録を取りますか?')
    expect(calendarPromptText('ja', '週次定例')).toEqual({ title: '会議が始まっていませんか?', body: '予定「週次定例」の時間です。議事録を取りますか?' })
    expect(callPromptText('en', { app: zoom, eventTitle: null })).toEqual({
      title: 'Has a meeting started?', body: 'Zoom is using the microphone and speaker. Take minutes?'
    })
  })
})

describe('S75-4 同じ通話には一度だけ、10 秒続いてから聞く', () => {
  function setup(initial: { readers?: CaptureReader[] | null; enabled?: boolean; listening?: boolean; event?: string | null } = {}) {
    const state = {
      readers: initial.readers === undefined ? [] : initial.readers as CaptureReader[] | null,
      enabled: initial.enabled ?? true,
      listening: initial.listening ?? false,
      event: initial.event ?? null as string | null,
      now: 0
    }
    const ask = vi.fn<MeetingCallPromptPorts['ask']>()
    const startMinutes = vi.fn(async () => { state.listening = true })
    const observe = vi.fn(async () => state.readers === null ? null : { readers: state.readers, selfPids: [42] })
    const currentEvent = vi.fn(async () => state.event)
    const prompt = new MeetingCallPrompt({
      enabled: () => state.enabled,
      listening: () => state.listening,
      observe,
      currentEvent,
      ask,
      startMinutes,
      now: () => state.now
    })
    const tick = async (): Promise<void> => { await prompt.tick(); state.now += CALL_PROMPT_INTERVAL_MS }
    return { state, ask, startMinutes, observe, currentEvent, prompt, tick }
  }

  it('10 秒続いた通話で一度だけ聞き、押したら議事録を始める。押した時点で録音中なら何もしない', async () => {
    const { ask, startMinutes, tick } = setup({ readers: [reader('us.zoom.xos')] })
    await tick() // 0s
    await tick() // 5s
    expect(ask).not.toHaveBeenCalled()
    await tick() // 10s
    await tick() // 15s
    expect(CALL_SUSTAIN_MS).toBe(10_000)
    expect(ask).toHaveBeenCalledOnce()
    expect(ask.mock.calls[0][0]).toMatchObject({ app: { id: 'zoom' }, eventTitle: null })
    ask.mock.calls[0][1]()
    expect(startMinutes).toHaveBeenCalledOnce()
    ask.mock.calls[0][1]()
    expect(startMinutes).toHaveBeenCalledOnce()
  })

  it('10 秒に満たない同時使用(Siri の応答・短い確認音など)は、途切れたら数え直す', async () => {
    const { state, ask, tick } = setup({ readers: [reader('com.example.assistant')] })
    await tick() // 0s
    await tick() // 5s
    state.readers = []
    await tick() // 10s 途切れ
    state.readers = [reader('com.example.assistant')]
    await tick() // 15s
    await tick() // 20s
    expect(ask).not.toHaveBeenCalled()
    await tick() // 25s = 続いて 10 秒
    expect(ask).toHaveBeenCalledOnce()
  })

  it('聞いた後の短い途切れ(ミュート・デバイス切替)は同じ通話。猶予を超えて途切れた後の通話では聞き直す', async () => {
    const { state, ask, tick } = setup({ readers: [reader('us.zoom.xos')] })
    for (let i = 0; i < 3; i += 1) await tick()
    expect(ask).toHaveBeenCalledOnce()
    state.readers = []
    state.now += CALL_END_GRACE_MS - 2 * CALL_PROMPT_INTERVAL_MS
    await tick()
    state.readers = [reader('us.zoom.xos')]
    for (let i = 0; i < 3; i += 1) await tick()
    expect(ask).toHaveBeenCalledOnce()

    state.readers = []
    state.now += CALL_END_GRACE_MS + 1
    await tick()
    state.readers = [reader('us.zoom.xos')]
    for (let i = 0; i < 3; i += 1) await tick()
    expect(ask).toHaveBeenCalledTimes(2)
  })

  it('録音中に始まった通話は聞かず、録音を止めた後も同じ通話が続く間は聞かない', async () => {
    const { state, ask, tick } = setup({ readers: [reader('us.zoom.xos')], listening: true })
    await tick()
    state.listening = false
    for (let i = 0; i < 4; i += 1) await tick()
    expect(ask).not.toHaveBeenCalled()
  })

  it('予定の時間帯なら予定名を添える。予定が読めなくても聞く', async () => {
    const withEvent = setup({ readers: [reader('com.brave.Browser.helper')], event: '週次定例' })
    for (let i = 0; i < 3; i += 1) await withEvent.tick()
    expect(withEvent.ask.mock.calls[0][0]).toMatchObject({ app: { id: 'brave' }, eventTitle: '週次定例' })

    const broken = setup({ readers: [reader('us.zoom.xos')] })
    broken.currentEvent.mockRejectedValue(new Error('calendar helper failed'))
    for (let i = 0; i < 3; i += 1) await broken.tick()
    expect(broken.ask.mock.calls[0][0]).toMatchObject({ app: { id: 'zoom' }, eventTitle: null })
  })

  it('同時に複数の通話が続いても通知は 1 件(表のアプリを先に)', async () => {
    const { ask, tick } = setup({ readers: [reader('com.example.other', { pid: 1 }), reader('us.zoom.xos', { pid: 2 })] })
    for (let i = 0; i < 4; i += 1) await tick()
    expect(ask).toHaveBeenCalledOnce()
    expect(ask.mock.calls[0][0].app?.id).toBe('zoom')
  })

  it('OFF なら観測しない。観測できない(helper 失敗・macOS 14 未満)ときは黙って次回へ', async () => {
    const off = setup({ readers: [reader('us.zoom.xos')], enabled: false })
    for (let i = 0; i < 3; i += 1) await off.tick()
    expect(off.observe).not.toHaveBeenCalled()
    off.state.enabled = true
    for (let i = 0; i < 3; i += 1) await off.tick()
    expect(off.ask).toHaveBeenCalledOnce()

    const blind = setup({ readers: null })
    await blind.tick()
    blind.observe.mockRejectedValueOnce(new Error('helper failed'))
    await blind.tick()
    expect(blind.ask).not.toHaveBeenCalled()
  })
})

describe('S75-5 会議の問いの通知は 1 枠', () => {
  const notice = () => ({ on: vi.fn(), show: vi.fn(), close: vi.fn() })
  const text = (title: string) => ({ title, body: '議事録を取りますか?' })

  it('新しい問いは前の未処理の問いを閉じて置き換え、ボタンでも本体のクリックでも受け入れる', () => {
    const shown: Array<ReturnType<typeof notice> & { text: { title: string; body: string } }> = []
    const ask = createMinutesQuestionSlot((content) => { const n = { ...notice(), text: content }; shown.push(n); return n })
    const acceptCalendar = vi.fn()
    const acceptCall = vi.fn()
    ask(text('予定'), acceptCalendar)
    ask(text('通話'), acceptCall)
    expect(shown.map((n) => n.text.title)).toEqual(['予定', '通話'])
    expect(shown[0].close).toHaveBeenCalledOnce()
    expect(shown[1].close).not.toHaveBeenCalled()
    expect(shown[1].show).toHaveBeenCalledOnce()
    expect(shown[1].on.mock.calls).toEqual([['action', acceptCall], ['click', acceptCall]])
  })

  it('通知を出せない環境では何もしない(前の問いも閉じない)', () => {
    const first = notice()
    let supported = true
    const ask = createMinutesQuestionSlot(() => supported ? first : null)
    ask(text('a'), vi.fn())
    supported = false
    ask(text('b'), vi.fn())
    expect(first.close).not.toHaveBeenCalled()
  })
})

describe('N5(監査 2026-09-29): 待機中は自分のプロセス木を引かない', () => {
  it('入力と出力を同時に使う読み手が居なければ ps は要らず、居れば要る', () => {
    expect(needsOwnProcessTree([])).toBe(false)
    expect(needsOwnProcessTree([{ pid: 10, bundleId: 'com.apple.Music', output: true, inputs: [] }] as never)).toBe(false)
    expect(needsOwnProcessTree([{ pid: 11, bundleId: 'com.aqua.voice', output: false, inputs: ['BuiltInMic'] }] as never)).toBe(false)
    expect(needsOwnProcessTree([{ pid: 12, bundleId: 'us.zoom.xos', output: true, inputs: ['BuiltInMic'] }] as never)).toBe(true)
  })
})

