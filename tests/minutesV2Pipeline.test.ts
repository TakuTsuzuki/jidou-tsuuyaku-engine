import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { TranscriptSegment } from '@shared/types'
import { buildTurns } from '@shared/minutesV2/turns'
import { buildRoster } from '@shared/minutesV2/roster'
import { scoreMinutes, passes, type GoldMinutes } from '@shared/minutesV2/evaluate'
import { renderComposedMinutes } from '@shared/minutesV2/render'
import { readCloudMinutes, topicsFromBoundaries, windowTurns, composeCloudMinutes, cloudSystemPrompt } from '../src/main/minutesV2/cloudComposer'
import { commitmentCandidates, sameTask, cleanTaskPhrase, composeLocalMinutes } from '../src/main/minutesV2/localComposer'
import { composeDraft } from '../src/main/minutesV2/compose'
import { MinutesDraftService, minutesBodyOnly, type MinutesDraftDeps } from '../src/main/minutesV2/draftService'
import type { Llm } from '../src/main/pipeline/llm'

const seg = (id: string, speaker: string, startMs: number, text: string): TranscriptSegment =>
  ({ id, speaker, lang: 'ja', text, isFinal: true, startMs, endMs: startMs + 4_000 })

const meeting = [
  seg('remote:g1:apple-0', 'S?', 0, 'WPIで提案した臓器連関のモデルを説明します。ダイナミックGNNで他の臓器への影響を推定します。'),
  seg('me:g1:apple-0', 'me', 60_000, '回帰モデルなら作れるので実験の予言はできそうです。'),
  seg('remote:g1:apple-1', 'S?', 120_000, 'センター長にプレゼンして了承を得たら、また相談させてください。'),
  seg('me:g1:apple-1', 'me', 180_000, 'はい。平原先生に返信するときに川上さんを入れます。'),
  seg('remote:g1:apple-2', 'S?', 240_000, 'ちょっと今画面共有してますね。子どもが一歳になったそうでおめでとうございます。')
]

function fakeLlm(reply: (request: { messages: { role: string; content: string }[]; structuredOutput?: string; response_format?: unknown }) => string, local = false): Llm & { calls: unknown[] } {
  const calls: unknown[] = []
  return {
    calls,
    client: { chat: { completions: { create: vi.fn(async (request: never) => { calls.push(request); return { choices: [{ message: { content: reply(request) } }] } }) } } } as never,
    fastModel: 'm', qualityModel: 'm', label: 'fake', local, provider: local ? 'apple' : 'openai'
  }
}

describe('MINUTES-REBUILD §3.2 クラウド経路', () => {
  const turns = buildTurns(meeting)
  const roster = buildRoster(['me', 'S?'], { title: 'MTG w 都築/川上さん' })

  it('議題は切れ目から作り、全ターンがどれかの議題に入る(先頭は必ず T1 から)', () => {
    const topics = topicsFromBoundaries([
      { title: '今後の進め方', startTurn: 'T3', summary: 's2', points: [] },
      { title: '臓器連関モデル', startTurn: 'T2', summary: 's1', points: [] },
      { title: '重複', startTurn: 'T3', summary: 'dup', points: [] },
      { title: '不明', startTurn: 'T99', summary: 'x', points: [] }
    ], turns)
    expect(topics.map((topic) => [topic.title, topic.turnIds])).toEqual([
      ['臓器連関モデル', ['T1', 'T2']],
      ['今後の進め方', ['T3', 'T4', 'T5']]
    ])
  })

  it('プロンプトへ内部 ID を渡さず、名簿の名前と担当の選択肢を渡す', () => {
    const prompt = cloudSystemPrompt({ roster, lang: 'ja', calendarTitle: 'MTG w 都築/川上さん', glossary: ['都築', '川上'] })
    expect(prompt).toContain('都築 (the user who recorded this meeting), 川上さん')
    expect(prompt).toContain('owner: exactly one of 都築 / 川上さん / 未定')
    expect(prompt).not.toMatch(/(?:^|\s)(?:S\?|me):/mu)
  })

  it('JSON schema で1回生成し、不変条件を通した構造を返す', async () => {
    const llm = fakeLlm((request) => {
      expect(request.response_format).toMatchObject({ type: 'json_schema' })
      expect(request.messages[1].content).toContain('T3 [02:00] 川上さん: センター長に')
      return JSON.stringify({
        overview: '臓器連関モデルの共同研究と今後の進め方を確認した。',
        topics: [{ title: '臓器連関モデル', startTurn: 'T1', summary: '川上さんがダイナミックGNNによる臓器連関モデルを説明した。', points: [] },
          { title: '今後の進め方', startTurn: 'T3', summary: '川上さんはセンター長の了承後に相談すると述べた。', points: [] }],
        decisions: [],
        actions: [
          { owner: '川上さん', task: 'センター長へプレゼンして了承を得る', deadline: '未定', turnIds: ['T3'] },
          { owner: '都築', task: '平原先生への返信に川上さんを入れる', deadline: '未定', turnIds: ['T4'] },
          { owner: '川上さん', task: '画面共有してますね', deadline: '未定', turnIds: ['T5'] }
        ],
        openQuestions: [],
        offTopicTurns: ['T5']
      })
    })
    const result = await composeDraft({ segments: meeting, backend: 'cloud', llm, lang: 'ja', calendar: { title: 'MTG w 都築/川上さん', startMs: 0, endMs: 1, calendar: 'x' }, glossary: [] })
    expect(result.composed.actions.map((action) => [action.owner, action.task])).toEqual([
      ['川上さん', 'センター長へプレゼンして了承を得る'],
      ['都築', '平原先生への返信に川上さんを入れる']
    ])
    expect(result.report.droppedActions).toBe(1)
  })

  it('長い会議は時間窓に分けて統合し、概要だけ作り直す', async () => {
    expect(windowTurns(turns, 80).length).toBeGreaterThan(1)
    const llm = fakeLlm((request) => request.response_format
      ? JSON.stringify({ overview: 'x', topics: [{ title: 't', startTurn: request.messages[1].content.split(' ')[0], summary: 's。', points: [] }], decisions: [], actions: [], openQuestions: [], offTopicTurns: [] })
      : '全体の概要。')
    const composed = await composeCloudMinutes(llm, { turns, roster, lang: 'ja', glossary: [] }, 80)
    expect(composed.overview).toBe('全体の概要。')
    expect(readCloudMinutes(null, turns).topics).toEqual([])
  })
})

describe('MINUTES-REBUILD §3.3 端末内経路', () => {
  const turns = buildTurns(meeting)
  const roster = buildRoster(['me', 'S?'], { title: 'MTG w 都築/川上さん' })

  it('Next Action の候補は約束・依頼の言い回しから決定的に拾い、状態文は拾わない', () => {
    const candidates = commitmentCandidates(turns)
    expect(candidates.map((candidate) => [candidate.turnId, candidate.request])).toEqual([['T3', false], ['T4', false]])
  })

  it('作業名の言い換えは前置きの名前・呼びかけを落とし、言い換えの重複をまとめる', () => {
    expect(cleanTaskPhrase('都築: 川上さん、平原先生に返信する。', roster)).toBe('平原先生に返信する')
    expect(sameTask('センター長にプレゼンして了承を得ること', 'センター長にプレゼン')).toBe(true)
    expect(sameTask('平原先生に返信する', 'センター長にプレゼンする')).toBe(false)
  })

  it('窓の抽出・議題の結合・作業名・概要を小さな呼び出しで行い、担当は発話の形で決める', async () => {
    const llm = fakeLlm((request) => {
      if (request.structuredOutput === 'minutes-window-v2') return JSON.stringify({ title: '臓器連関と進め方', summary: '川上さんが臓器連関モデルを説明した。', facts: [], offTopic: false, agreed: [], open: [] })
      if (request.structuredOutput === 'minutes-same-topic-v2') return JSON.stringify({ same: true })
      if (request.structuredOutput === 'minutes-topic-v2') return JSON.stringify({ title: '臓器連関と進め方', summary: '合わせた要約。' })
      if (request.messages[0].content.startsWith('Rewrite')) return request.messages[1].content.includes('平原') ? '都築: 平原先生への返信に川上さんを入れる' : 'センター長へプレゼンして了承を得る'
      return '共同研究の進め方を確認した。'
    }, true)
    const progress: number[] = []
    const composed = await composeLocalMinutes(llm, { turns, roster, lang: 'ja', glossary: [], onProgress: (done) => progress.push(done) })
    expect(composed.actions.map((action) => [action.owner, action.task])).toEqual([
      ['川上さん', 'センター長へプレゼンして了承を得る'],
      ['都築', '平原先生への返信に川上さんを入れる']
    ])
    expect(composed.topics.flatMap((topic) => topic.turnIds)).toEqual(turns.map((turn) => turn.id))
    expect(progress.at(-1)).toBeGreaterThan(0)
    // 2 回目は保存済みの途中結果だけで済み、モデルを呼ばない
    const work: Record<string, unknown> = {}
    await composeLocalMinutes(llm, { turns, roster, lang: 'ja', glossary: [] }, { work })
    const callsAfterFirst = llm.calls.length
    await composeLocalMinutes(llm, { turns, roster, lang: 'ja', glossary: [] }, { work })
    expect(llm.calls.length).toBe(callsAfterFirst)
  })
})

describe('MINUTES-REBUILD §4 評価', () => {
  const gold: GoldMinutes = {
    formatVersion: 1, stamp: 'meeting-x', participants: { me: '都築', remote: '川上さん' },
    actions: [{ id: 'NA1', owner: 'remote', task: 'センター長へプレゼン', evidenceSec: [120] }, { id: 'NA2', owner: 'me', task: '平原先生へ返信', evidenceSec: [180] }],
    decisions: [], questions: [],
    topics: [{ id: 'T1', fromSec: 0, toSec: 100, title: 'モデル', keyTerms: ['GNN'] }, { id: 'T2', fromSec: 110, toSec: 200, title: '進め方', keyTerms: ['センター長'] }, { id: 'T3', fromSec: 230, toSec: 260, title: '雑談', keyTerms: [], offTopic: true }],
    glossary: [{ correct: '都築', wrong: ['続木'] }]
  }
  const turns = buildTurns(meeting)
  const roster = buildRoster(['me', 'S?'], { title: 'MTG w 都築/川上さん' })

  it('正解と突き合わせて Next Action の再現率・適合率、議題と時間の被覆を出す', () => {
    const markdown = renderComposedMinutes({
      backend: 'cloud', overview: '概要。', decisions: [], openQuestions: [], offTopicTurnIds: ['T5'], pendingTurnIds: [],
      topics: [{ title: 'モデル', summary: 'ダイナミックGNNの説明。', points: [], turnIds: ['T1', 'T2'] }, { title: '進め方', summary: 'センター長への説明後に相談する。', points: [], turnIds: ['T3', 'T4'] }],
      actions: [{ owner: '川上さん', task: 'センター長へプレゼンする', deadline: '未定', turnIds: ['T3'] }, { owner: '未定', task: '返信する', deadline: '未定', turnIds: ['T4'] }]
    }, roster, turns)
    const score = scoreMinutes(markdown, meeting.map(({ id, speaker, startMs, text }) => ({ id, speaker, startMs, text })), gold)
    expect(score).toMatchObject({ topicCoverage: 1, actionRecall: 0.5, actionPrecision: 0.5, timeCoverage: 1, internalSpeakerIds: 0, duplicateSentences: 0, glossaryErrors: 0 })
    expect(score.missedActions).toEqual(['NA2'])
    expect(passes(score, 'cloud').failed).toEqual(['Q3 actionRecall', 'Q4 actionPrecision'])
  })
})

describe('S76 生成→校正→保存', () => {
  function service(overrides: Partial<MinutesDraftDeps> = {}): { service: MinutesDraftService; dir: string; saved: { title: string; body: string }[]; calendar: string[]; learned: string[] } {
    const dir = mkdtempSync(join(tmpdir(), 'minutes-v2-'))
    const stamp = 'meeting-20260923-172456'
    mkdirSync(join(dir, 'sessions', stamp), { recursive: true })
    writeFileSync(join(dir, 'sessions', stamp, 'segments.jsonl'), meeting.map((segment, index) => JSON.stringify({ v: 1, seq: index + 1, at: index, kind: 'upsert', segment })).join('\n'))
    writeFileSync(join(dir, 'sessions', stamp, 'meeting.json'), JSON.stringify({ t0WallMs: Date.UTC(2026, 8, 23, 8, 24), myLang: 'ja', meetingLang: 'ja' }))
    const saved: { title: string; body: string }[] = []
    const calendar: string[] = []
    const learned: string[] = []
    const llm = fakeLlm(() => JSON.stringify({ overview: '概要。', topics: [{ title: '進め方', startTurn: 'T1', summary: 'S?は説明した。', points: [] }], decisions: [], actions: [], openQuestions: [], offTopicTurns: [] }))
    return {
      dir, saved, calendar, learned,
      service: new MinutesDraftService({
        userDataDir: dir,
        currentStamp: () => null,
        liveSegments: () => null,
        readCalendar: async () => ({ title: 'MTG w 都築/川上さん', startMs: 0, endMs: 1, calendar: 'x', attendees: [] }),
        resolveLlm: async () => llm,
        cloudAvailability: async () => ({ available: false, reason: 'OpenAI の API キーが未設定です' }),
        historyTitle: () => '共同研究の相談',
        glossary: () => [],
        resolveFolder: async () => dir,
        saveToFolder: (_dir, title, body) => { saved.push({ title, body }); return join(dir, `${title}.md`) },
        syncCalendar: async (_stamp, minutes) => { calendar.push(minutes); return { calendar: 'written' } },
        notifyHistoryChanged: () => {},
        learnFromMinutes: (body) => { learned.push(body) },
        progress: () => {},
        ...overrides
      })
    }
  }

  it('クラウドが使えないときは端末内だけを選べる状態として返す', async () => {
    const { service: s } = service()
    const options = await s.options('meeting-20260923-172456')
    expect(options.stamp).toBe('meeting-20260923-172456')
    expect(options.options.find((option) => option.backend === 'cloud')).toMatchObject({ available: false, reason: 'OpenAI の API キーが未設定です' })
    expect((await s.options('meeting-../../etc')).stamp).toBeNull()
  })

  it('履歴の会議から下書きを作り、校正後の本文と付け直した名前で保存し、カレンダーへは1回だけ書く', async () => {
    const { service: s, dir, saved, calendar, learned } = service()
    const result = await s.start({ stamp: 'meeting-20260923-172456', backend: 'cloud' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.draft.markdown).toContain('川上さんは説明した。')
    // S5-3b: 校正欄は人が読んで直す本文。根拠コメントは載せない(載せると保存ファイルとカレンダーへ流れる)
    expect(result.draft.markdown).toContain('### 進め方')
    expect(result.draft.markdown).not.toContain('<!--')
    expect(result.draft.meta.title).toBe('2026-09-23 共同研究の相談')
    const edited = result.draft.markdown.replace('川上さんは説明した。', '川上英良さんが説明した。')
    const save = await s.save({ stamp: 'meeting-20260923-172456', markdown: `${edited}\n\n## 文字起こし全文\n- 余計`, names: { 'S?': '川上英良さん' } })
    expect(save).toMatchObject({ ok: true, calendar: 'written' })
    expect(saved[0].body).toContain('- **[02:00] 川上英良さん**: センター長に')
    expect(saved[0].body).not.toContain('- 余計')
    expect(saved[0].body).not.toContain('<!--')
    expect(calendar).toEqual([minutesBodyOnly(edited)])
    expect(learned).toEqual([saved[0].body]) // R13: 保存した版から学ぶ
    expect(readFileSync(join(dir, 'sessions', 'meeting-20260923-172456', 'minutes.md'), 'utf8')).toContain('川上英良さんが説明した。')
  })

  it('下書きなしの保存と、生成の中止を区別して返す', async () => {
    const { service: s } = service({
      resolveLlm: async () => ({ ...fakeLlm(() => '{}'), client: { chat: { completions: { create: (_r: unknown, o: { signal: AbortSignal }) => new Promise((_, reject) => o.signal.addEventListener('abort', () => reject(new Error('aborted')))) } } } } as never)
    })
    expect(await s.save({ stamp: 'meeting-20260923-172456', markdown: 'x' })).toMatchObject({ ok: false })
    const pending = s.start({ stamp: 'meeting-20260923-172456', backend: 'cloud' })
    await new Promise((resolve) => setTimeout(resolve, 10))
    s.cancel()
    expect(await pending).toMatchObject({ ok: false, cancelled: true })
  })
})
