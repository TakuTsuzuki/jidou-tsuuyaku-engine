import { describe, expect, it } from 'vitest'
import type { TranscriptSegment } from '@shared/types'
import { buildTurns, isBackchannel } from '@shared/minutesV2/turns'
import { buildRoster, namesFromTitle, rosterName, renameRosterEntry } from '@shared/minutesV2/roster'
import { enforceInvariants, isStateNotTask, markdownViolations, replaceInternalSpeakerIds } from '@shared/minutesV2/invariants'
import { renderComposedMinutes, renderMinutesFile, replaceName, stripSourceComments } from '@shared/minutesV2/render'
import type { ComposedMinutes } from '@shared/minutesV2/types'

const seg = (id: string, speaker: string, startMs: number, text: string, endMs = startMs + 3_000): TranscriptSegment =>
  ({ id, speaker, lang: 'ja', text, isFinal: true, startMs, endMs })

const composed = (patch: Partial<ComposedMinutes>): ComposedMinutes => ({
  backend: 'cloud', overview: '', topics: [], decisions: [], actions: [], openQuestions: [], offTopicTurnIds: [], pendingTurnIds: [], ...patch
})

describe('MINUTES-REBUILD §3.1 ターン化', () => {
  it('相槌だけの発話を除き、同じ話者の連続発話を1ターンに連結する', () => {
    const turns = buildTurns([
      seg('r0', 'S?', 0, 'UKバイオバンクのデータで臓器連関を抽出する話を始めています。'),
      seg('m0', 'me', 1_000, 'うん'),
      seg('r1', 'S?', 4_000, 'ダイナミックGNNで推定します。'),
      seg('m1', 'me', 9_000, 'なるほど。回帰モデルなら作れます。'),
      seg('m2', 'me', 12_000, 'はいはい。')
    ])
    expect(turns.map((t) => [t.id, t.speaker, t.segmentIds])).toEqual([
      ['T1', 'S?', ['r0', 'r1']],
      ['T2', 'me', ['m1']]
    ])
    expect(turns[0].text).toBe('UKバイオバンクのデータで臓器連関を抽出する話を始めています。ダイナミックGNNで推定します。')
  })

  it('相槌の判定は内容のある文を落とさない', () => {
    expect(isBackchannel('はいはいはい。')).toBe(true)
    expect(isBackchannel('うん、なるほど')).toBe(true)
    expect(isBackchannel('はい、わかりました。ちょっと相談させてください')).toBe(false)
  })
})

describe('MINUTES-REBUILD §3.1 話者名簿', () => {
  it('題名「MTG w 都築/川上さん」から敬称付きと敬称なしを分ける', () => {
    expect(namesFromTitle('MTG w 都築/川上さん')).toEqual({ honorific: ['川上さん'], bare: ['都築'] })
  })

  it('1:1 で出席者に表示名が無くても、題名から自分と相手を推定する(2026-09-23 実データ)', () => {
    const roster = buildRoster(['me', 'S?'], {
      title: 'MTG w 都築/川上さん',
      attendees: [{ email: 'other@example.com' }, { email: 'me@example.jp', isCurrentUser: true }]
    })
    expect(rosterName(roster, 'me')).toBe('都築')
    expect(rosterName(roster, 'S?')).toBe('川上さん')
    expect(roster.entries.find((e) => e.speaker === 'S?')).toMatchObject({ inferred: true, source: 'title' })
  })

  it('出席者名があればそれを使い、1:1 なら相手レーン全体をその人にする', () => {
    const roster = buildRoster(['me', 'S?'], {
      title: '定例',
      attendees: [{ name: 'Eiryo Kawakami', email: 'e@example.com' }, { name: 'Taku Tsuzuki', isCurrentUser: true }]
    })
    expect(rosterName(roster, 'me')).toBe('Taku Tsuzuki')
    expect(rosterName(roster, 'S?')).toBe('Eiryo Kawakami')
  })

  it('予定が無ければ「自分」「相手」。内部 ID は名簿の外でも表示しない', () => {
    const roster = buildRoster(['me', 'S?'], null)
    expect(rosterName(roster, 'me')).toBe('自分')
    expect(rosterName(roster, 'S?')).toBe('相手')
    expect(rosterName(roster, 'S7')).toBe('相手')
  })

  it('話者分離された多人数は相手1/相手2、出席者名は候補に回す', () => {
    const roster = buildRoster(['me', 'S1', 'S2'], {
      title: '週次',
      attendees: [{ name: '山田' }, { name: '佐藤' }, { name: '自分', isCurrentUser: true }]
    })
    expect(rosterName(roster, 'S1')).toBe('相手1')
    expect(rosterName(roster, 'S2')).toBe('相手2')
    expect(roster.candidates).toEqual(['山田', '佐藤'])
  })

  it('人が付け直した名前は推定印を外す', () => {
    const roster = renameRosterEntry(buildRoster(['me', 'S?'], null), 'S?', '川上英良')
    expect(roster.entries.find((e) => e.speaker === 'S?')).toMatchObject({ name: '川上英良', inferred: false, source: 'user' })
  })
})

describe('MINUTES-REBUILD §3.4 不変条件', () => {
  const turns = buildTurns([
    seg('r0', 'S?', 0, 'ちょっと今画面共有してますね。'),
    seg('m0', 'me', 5_000, 'はい、平原先生に返信するときに川上さんを入れます。'),
    seg('r1', 'S?', 10_000, 'センター長にプレゼンして了承を得たら、また相談させてください。')
  ])
  const roster = buildRoster(['me', 'S?'], { title: 'MTG w 都築/川上さん' })

  it('本文の S? / S？ / S1 / me: を名簿の名前へ置き換える', () => {
    expect(replaceInternalSpeakerIds('S?は、UKバイオバンクを使う。S？ が説明。meは同意。', roster))
      .toBe('川上さんは、UKバイオバンクを使う。川上さん が説明。都築は同意。')
  })

  it('根拠コメント内の segment ID(me:g1:…)は書き換えない', () => {
    expect(replaceInternalSpeakerIds('- S?は説明した。 <!-- sources: me:g1:apple-4, remote:g1:apple-0 -->', roster))
      .toBe('- 川上さんは説明した。 <!-- sources: me:g1:apple-4, remote:g1:apple-0 -->')
  })

  it('状態・現在進行の文は Next Action にしない(「画面共有してますね」事故)', () => {
    expect(isStateNotTask('ちょっと今画面共有してますね。')).toBe(true)
    expect(isStateNotTask('検討しています')).toBe(true)
    expect(isStateNotTask('平原先生へ返信する')).toBe(false)
    expect(isStateNotTask('センター長へプレゼンして了承を得る')).toBe(false)
  })

  it('担当は名簿の名前か未定、期限は原文にある言い回しだけ', () => {
    const { composed: out, report } = enforceInvariants(composed({
      actions: [
        { owner: '川上さん', task: 'ちょっと今画面共有してますね。', deadline: '未定', turnIds: ['T1'] },
        { owner: '都築', task: '平原先生へ返信する際に川上さんを入れる', deadline: '来週', turnIds: ['T2'] },
        { owner: '鈴木氏', task: 'センター長へプレゼンして了承を得る', deadline: '未定', turnIds: ['T3', 'T99'] }
      ]
    }), roster, turns)
    expect(out.actions).toEqual([
      { owner: '都築', task: '平原先生へ返信する際に川上さんを入れる', deadline: '未定', turnIds: ['T2'] },
      { owner: '未定', task: 'センター長へプレゼンして了承を得る', deadline: '未定', turnIds: ['T3'] }
    ])
    expect(report.droppedActions).toBe(1)
  })

  it('文書内の重複文・システム文言・長い見出し・私語の議題を落とす', () => {
    const repeated = 'S? は、肝臓のモデル化にダイナミック GNNを使用することを提案した。'
    const { composed: out, report } = enforceInvariants(composed({
      overview: '臓器連関モデルと共同研究の枠組みを議論した。臓器連関モデルと共同研究の枠組みを議論した。',
      topics: [
        { title: '肝臓のモデル化', summary: repeated, points: [], turnIds: ['T1'] },
        { title: 'モデルの実装', summary: repeated, points: [], turnIds: ['T2'] },
        { title: '利権の方でねえっとちょっと今あのえっと僕のチームがちょっと今あの非常になんかややこしい状況になっていて', summary: 'この区間は指定言語で要約できませんでした。原文は文字起こしで確認できます。', points: ['理研のチーム体制を再編する提案がある。'], turnIds: ['T3'] },
        { title: '雑談', summary: '子どもの話。', points: [], turnIds: ['T1'] }
      ],
      offTopicTurnIds: []
    }), roster, turns)
    expect(out.topics.map((t) => t.title)).toEqual(['肝臓のモデル化', '理研のチーム体制を再編する提案がある', '雑談'])
    expect(out.topics[0].summary).toBe('川上さん は、肝臓のモデル化にダイナミック GNNを使用することを提案した。')
    expect(out.overview).toBe('臓器連関モデルと共同研究の枠組みを議論した。')
    expect(report).toMatchObject({ duplicateSentences: 2, systemTexts: 1, longHeadings: 1 })
    const cut = enforceInvariants(composed({ overview: '共同研究の進め方を確認した。また、川上さんはオルガノイドの検証について' }), roster, turns)
    expect(cut.composed.overview).toBe('共同研究の進め方を確認した。')
    const offTopic = enforceInvariants(composed({ topics: [{ title: '雑談', summary: '子どもの話。', points: [], turnIds: ['T1'] }], offTopicTurnIds: ['T1'] }), roster, turns)
    expect(offTopic.composed.topics).toEqual([])
  })
})

describe('MINUTES-REBUILD §3.4 描画', () => {
  const segments = [
    seg('remote:g1:apple-0', 'S?', 0, 'センター長にプレゼンして了承を得たら、また相談させてください。'),
    seg('me:g1:apple-0', 'me', 65_000, '科学大での立場が得られたら共有します。')
  ]
  const turns = buildTurns(segments)
  const roster = buildRoster(['me', 'S?'], { title: 'MTG w 都築/川上さん' })
  const body = renderComposedMinutes(composed({
    overview: '共同研究の進め方を確認した。',
    topics: [{ title: '今後の進め方', summary: '川上さんがセンター長へプレゼンし、方向性が決まり次第相談する。', points: ['都築は科学大での立場を共有する。'], turnIds: ['T1', 'T2'] }],
    actions: [{ owner: '川上さん', task: 'センター長へプレゼンして了承を得る', deadline: '未定', turnIds: ['T1'] }]
  }), roster, turns)

  it('根拠は segment ID の sources コメントで持ち、議題に開始時刻を付ける', () => {
    expect(body).toContain('- [ ] **センター長へプレゼンして了承を得る**（担当: 川上さん / 期限: 未定） <!-- sources: remote:g1:apple-0 -->')
    expect(body).toContain('### 今後の進め方（00:00〜）')
    expect(body).toContain('<!-- sources: remote:g1:apple-0, me:g1:apple-0 -->')
    expect(body).toContain('- 都築（自分）')
  })

  it('S5-3b: 人が読む面へ渡す本文は根拠コメントを外し、文と空行の形は崩さない', () => {
    const shown = stripSourceComments(body)
    expect(shown).not.toContain('<!--')
    expect(shown).not.toContain('sources')
    expect(shown).toContain('- [ ] **センター長へプレゼンして了承を得る**（担当: 川上さん / 期限: 未定）\n')
    // 議題の根拠は独立した1行だった。行ごと消し、要点の直後に空行が1つだけ残る
    expect(shown).toContain('- 都築は科学大での立場を共有する。\n\n## ❓ 未解決の問い')
    expect(shown.split('\n').filter((line) => line !== line.trimEnd())).toEqual([])
    expect(stripSourceComments(shown)).toBe(shown)
    // 根拠以外の HTML コメントは利用者の文なので残す
    expect(stripSourceComments('- 本文 <!-- メモ -->')).toBe('- 本文 <!-- メモ -->')
  })

  it('保存ファイルの文字起こしも名簿の名前で、内部 ID の漏れは 0', () => {
    const file = renderMinutesFile({ stamp: 'meeting-20260923-172456', title: '2026-09-23 共同研究の進め方', startedAtMs: Date.UTC(2026, 8, 23, 8, 24), durationMin: 54, myLang: 'ja', meetingLang: 'ja', calendarTitle: 'MTG w 都築/川上さん' }, body, segments, roster)
    expect(file).toContain('- **[00:00] 川上さん**: センター長に')
    expect(file).toContain('- **[01:05] 都築**: 科学大での')
    expect(markdownViolations(file)).toEqual({ internalSpeakerIds: 0, systemTexts: 0, duplicateSentences: 0, longHeadings: 0 })
  })

  it('旧出力(18:28)の症状は markdownViolations で数字に出る', () => {
    const legacy = ['## 📋 概要', 'S?は、WPIのサイト訪問について言及した。', 'S?は、WPIのサイト訪問について言及した。', '### 未要約の発言', 'この区間は指定言語で要約できませんでした。原文は文字起こしで確認できます。'].join('\n')
    expect(markdownViolations(legacy)).toMatchObject({ internalSpeakerIds: 2, duplicateSentences: 1, systemTexts: 2 })
  })

  it('校正画面の名前の付け直しは編集済み本文の旧名を置き換える', () => {
    expect(replaceName('担当: 川上さん。川上さんが説明。', '川上さん', '川上英良さん')).toBe('担当: 川上英良さん。川上英良さんが説明。')
  })
})
