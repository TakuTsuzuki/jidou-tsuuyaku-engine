import { describe, expect, it } from 'vitest'
import {
  descendantPids,
  interpreterPathText,
  judgeInterpreterPath,
  meetingAppName,
  type CaptureReader
} from '../src/shared/interpreterPath'

const NINJA = 'NinjaMic16ch_UID'
const physical = new Set(['shokz:input', 'BuiltInMicrophoneDevice'])
const judge = (readers: CaptureReader[], selfPids: number[] = [100]) =>
  judgeInterpreterPath({ readers, ninjaUID: NINJA, isPhysicalInput: (uid) => physical.has(uid), selfPids })

describe('S6-14(v3)/AP-125 通訳経路の検証: 生声が届かず、AI音声が届く', () => {
  it('通話アプリが仮想マイクだけを読んでいれば ok(届け先のアプリ名を返す)', () => {
    expect(judge([{ pid: 7, bundleId: 'com.microsoft.teams2.modulehost', output: true, inputs: [NINJA] }]))
      .toEqual({ state: 'ok', apps: ['Microsoft Teams'] })
  })

  it('通話アプリ(入出力とも IO 中)が実マイクを読んでいれば raw_mic(2026-09-25 の実地: Teams が OpenComm2 を読む)', () => {
    expect(judge([{ pid: 1513, bundleId: 'com.microsoft.teams2.modulehost', output: true, inputs: ['shokz:input'] }]))
      .toEqual({ state: 'raw_mic', apps: ['Microsoft Teams'] })
  })

  it('仮想マイクと実マイクの両方を読む通話アプリも raw_mic(生声が混ざる)', () => {
    expect(judge([{ pid: 7, bundleId: 'us.zoom.xos', output: true, inputs: [NINJA, 'shokz:input'] }]))
      .toEqual({ state: 'raw_mic', apps: ['Zoom'] })
  })

  it('出力を使わない読み手(ディクテーション・設定画面の入力メーター)は通話の漏れと見なさない', () => {
    expect(judge([
      { pid: 7, bundleId: 'com.google.Chrome.helper', output: true, inputs: [NINJA] },
      { pid: 8, bundleId: 'aquavoice.macOSBridge', output: false, inputs: ['BuiltInMicrophoneDevice'] },
      { pid: 9, bundleId: 'com.apple.Sound-Settings.extension', output: false, inputs: ['shokz:input'] }
    ])).toEqual({ state: 'ok', apps: ['Google Chrome'] })
  })

  it('自分のプロセス木(実マイク取込・仮想マイクへの書込み)は数えない', () => {
    expect(judge([
      { pid: 100, bundleId: '', output: true, inputs: ['shokz:input', NINJA] },
      { pid: 26208, bundleId: '', output: false, inputs: ['shokz:input'] }
    ], [100, 26208])).toEqual({ state: 'no_reader', apps: [] })
  })

  it('誰も仮想マイクを読んでいなければ no_reader(AI音声が届かない)', () => {
    expect(judge([])).toEqual({ state: 'no_reader', apps: [] })
  })

  it('固定表に無いアプリは名前を返さない(画面では「会議アプリ」と書く。観測した文字列を出さない)', () => {
    expect(judge([{ pid: 42, bundleId: 'com.example.unknown', output: true, inputs: ['shokz:input'] }]))
      .toEqual({ state: 'raw_mic', apps: [] })
  })

  it('生声の漏れは、配送の有無より優先して報告する', () => {
    expect(judge([
      { pid: 7, bundleId: 'us.zoom.xos', output: true, inputs: [NINJA] },
      { pid: 8, bundleId: 'com.microsoft.teams2', output: true, inputs: ['shokz:input'] }
    ])).toEqual({ state: 'raw_mic', apps: ['Microsoft Teams'] })
  })

  it('同じアプリの複数プロセスは 1 つに畳む', () => {
    expect(judge([
      { pid: 7, bundleId: 'com.google.Chrome.helper', output: true, inputs: ['shokz:input'] },
      { pid: 8, bundleId: 'com.google.Chrome.helper.renderer', output: true, inputs: ['BuiltInMicrophoneDevice'] }
    ])).toEqual({ state: 'raw_mic', apps: ['Google Chrome'] })
  })
})

describe('会議アプリ名の固定表', () => {
  it('bundle ID の完全一致と「.」区切りの接頭辞だけで引く', () => {
    expect(meetingAppName('com.microsoft.teams2')).toBe('Microsoft Teams')
    expect(meetingAppName('com.microsoft.teams2.modulehost')).toBe('Microsoft Teams')
    expect(meetingAppName('us.zoom.xos')).toBe('Zoom')
    expect(meetingAppName('com.google.Chrome.helper')).toBe('Google Chrome')
    expect(meetingAppName('com.microsoft.teams2evil')).toBeNull()
    expect(meetingAppName('')).toBeNull()
  })
})

describe('自分のプロセス木', () => {
  it('main の子孫を孫以下まで辿る(helper が中継プロセス越しに起動されても除外する)', () => {
    const table: Array<[number, number]> = [[100, 1], [200, 100], [300, 200], [400, 1], [500, 400]]
    expect(descendantPids(100, table).sort((a, b) => a - b)).toEqual([100, 200, 300])
  })

  it('親子表が循環していても止まる', () => {
    expect(descendantPids(100, [[100, 200], [200, 100]]).sort((a, b) => a - b)).toEqual([100, 200])
  })
})

describe('利用者への文', () => {
  it('raw_mic はアプリ名と 1 操作を示し、名前が無ければ「会議アプリ」と書く', () => {
    expect(interpreterPathText({ state: 'raw_mic', apps: ['Microsoft Teams'] }, 'ja'))
      .toContain('「Microsoft Teams」')
    expect(interpreterPathText({ state: 'raw_mic', apps: ['Microsoft Teams'] }, 'ja'))
      .toContain('システムと同一')
    expect(interpreterPathText({ state: 'raw_mic', apps: [] }, 'ja')).toContain('会議アプリ')
    expect(interpreterPathText({ state: 'raw_mic', apps: ['Zoom'] }, 'en')).toContain('Zoom')
  })

  it('no_reader は AI 音声が届かないことを示し、ok は文を出さない', () => {
    expect(interpreterPathText({ state: 'no_reader', apps: [] }, 'ja')).toContain('仮想マイクを読んでいません')
    expect(interpreterPathText({ state: 'ok', apps: ['Zoom'] }, 'ja')).toBeNull()
  })
})
