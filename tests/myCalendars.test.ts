import { describe, expect, it } from 'vitest'
import {
  groupByAccount,
  isMeetingEvent,
  myCalendarsStatus,
  myCalendarsView,
  suggestMyCalendarIds,
  type EventCalendar
} from '../src/shared/myCalendars'
import { parseSettingsPatch } from '../src/main/settings'
import { DEFAULT_SETTINGS } from '../src/shared/types'

const calendar = (id: string, extra: Partial<EventCalendar> = {}): EventCalendar => ({
  id, title: id, sourceId: 'src-google', source: 'tsuzuki@epistra.jp', sourceType: 'calDAV', isDelegate: false,
  allowsContentModifications: true, isSubscribed: false, isDefault: false, type: 'calDAV', ...extra
})

// owner 2026-09-28 の実データの形: 自分の Google アカウント内に、同僚のカレンダーが同期されて並ぶ(予定 ID の接頭辞が同じ)
const epistra = [
  calendar('own', { title: 'tsuzuki@epistra.jp' }),
  calendar('tozuka', { title: 'Tozuka (Epistra)', allowsContentModifications: false }),
  calendar('holidays', { title: '日本の祝日', allowsContentModifications: false }),
  calendar('app', { title: '自動通訳くん', sourceId: 'src-icloud', source: 'iCloud' }),
  calendar('home', { title: 'ホーム', sourceId: 'src-icloud', source: 'iCloud' }),
  calendar('birthdays', { title: '誕生日', sourceId: 'src-other', source: 'その他', sourceType: 'birthdays', type: 'birthday' }),
  calendar('delegated', { title: 'boss@epistra.jp', sourceId: 'src-boss', source: 'boss@epistra.jp', isDelegate: true })
]

describe('S78-4 自分のカレンダーの推定(初期チェック)', () => {
  it('アカウント名と同じ名前の主カレンダーだけを推し、同僚・祝日・委任・アプリ・誕生日・iCloud の共有されうるカレンダーは推さない', () => {
    expect(suggestMyCalendarIds(epistra, 'app')).toEqual(['own'])
  })

  it('この Mac のローカルカレンダーは推す。既定カレンダーでも共有されうるもの・購読カレンダーは推さない(利用者がチェックする)', () => {
    expect(suggestMyCalendarIds([calendar('mac', { title: 'ローカル', source: 'このMac', sourceType: 'local' })], null)).toEqual(['mac'])
    expect(suggestMyCalendarIds([calendar('family', { title: '家族', sourceId: 'src-icloud', source: 'iCloud', isDefault: true })], null)).toEqual([])
    expect(suggestMyCalendarIds([calendar('feed', { title: 'feed', isDefault: true, isSubscribed: true })], null)).toEqual([])
  })
})

describe('S78-1 保存値の状態', () => {
  it('null は未設定、保存した ID に見つからないものがあれば失効(一部でも)、すべてあれば決定済み', () => {
    expect(myCalendarsStatus(null, epistra)).toBe('unset')
    expect(myCalendarsStatus(['gone'], epistra)).toBe('stale')
    // アカウントの全同期で一部の ID だけ変わると、そのアカウントの会議を黙って読まなくなる。聞き直す
    expect(myCalendarsStatus(['gone', 'own'], epistra)).toBe('stale')
    expect(myCalendarsStatus(['own', 'home'], epistra)).toBe('ok')
    // 「どれも自分のではない」と決めた空の選択は、決定済みとして扱い聞き直さない
    expect(myCalendarsStatus([], epistra)).toBe('ok')
  })

  it('画面の初期チェック: 未設定・失効なら推定、決定済みなら今ある保存値', () => {
    expect(myCalendarsView('fullAccess', null, epistra, 'app').selected).toEqual(['own'])
    // 失効: 残っている保存値(home)に推定(own)を足す
    expect(myCalendarsView('fullAccess', ['home', 'gone'], epistra, 'app')).toMatchObject({ status: 'stale', selected: ['home', 'own'] })
    expect(myCalendarsView('fullAccess', ['tozuka'], epistra, 'app')).toMatchObject({ status: 'ok', selected: ['tozuka'] })
  })

  it('選択肢はアカウントごとにまとめ、委任されたアカウントは後ろ。アプリのカレンダーと誕生日は出さない', () => {
    const view = myCalendarsView('fullAccess', null, epistra, 'app')
    expect(view.groups.map(group => [group.source, group.isDelegate, group.calendars.map(c => c.id)])).toEqual([
      ['tsuzuki@epistra.jp', false, ['own', 'tozuka', 'holidays']],
      ['iCloud', false, ['home']],
      ['boss@epistra.jp', true, ['delegated']]
    ])
    expect(groupByAccount([])).toEqual([])
  })
})

describe('S78-2 会議の予定の形', () => {
  const event = { eventId: 'e', title: 'MTG w ふなたにさん', startMs: 0, endMs: 30 * 60_000, calendar: 'tsuzuki@epistra.jp' }
  it('出席者のいない自分の予定も会議の予定として扱う(利用者の会議は出席者なしで入っていた)', () => {
    expect(isMeetingEvent({ ...event, attendees: [] })).toBe(true)
  })
  it('アプリが書いた予定(jido://note/)は会議の予定ではない。予定なし扱い(free)の枠も会議ではない', () => {
    expect(isMeetingEvent({ ...event, url: 'jido://note/0c9f1f5e-1111-4222-8333-944455556666' })).toBe(false)
    expect(isMeetingEvent({ ...event, url: 'https://zoom.us/j/1' })).toBe(true)
    expect(isMeetingEvent({ ...event, notes: 'jido://note/ の説明だけ(ID なし)' })).toBe(true)
    // 利用者が会議のメモの途中に貼ったノートのリンクでは、その会議を除かない(アプリの印はメモの 1 行目)
    expect(isMeetingEvent({ ...event, notes: '議題: 先週の続き\n参考: jido://note/0c9f1f5e-1111-4222-8333-944455556666' })).toBe(true)
    expect(isMeetingEvent({ ...event, availability: 'free' })).toBe(false)
    expect(isMeetingEvent({ ...event, availability: 'tentative' })).toBe(true)
  })
})

describe('S78-1 設定 myCalendarIds', () => {
  it('既定は未設定(null)。ID の配列と null だけを受け、空文字・重複・型違いは拒否する', () => {
    expect(DEFAULT_SETTINGS.myCalendarIds).toBeNull()
    expect(parseSettingsPatch({ myCalendarIds: ['a', 'b'] })).toEqual({ myCalendarIds: ['a', 'b'] })
    expect(parseSettingsPatch({ myCalendarIds: null })).toEqual({ myCalendarIds: null })
    expect(parseSettingsPatch({ myCalendarIds: [] })).toEqual({ myCalendarIds: [] })
    expect(parseSettingsPatch({ myCalendarIds: [''] })).toBeNull()
    expect(parseSettingsPatch({ myCalendarIds: ['a', 'a'] })).toBeNull()
    expect(parseSettingsPatch({ myCalendarIds: 'a' })).toBeNull()
    expect(parseSettingsPatch({ myCalendarIds: [1] })).toBeNull()
  })
})
