import { describe, expect, it } from 'vitest'
import { MinutesGenerator } from '../src/main/pipeline/minutes/MinutesGenerator'
import { buildFmRequest, type FmChatParams } from '../src/main/pipeline/appleFm'
import type { MeetingBrief, TranscriptSegment } from '../src/shared/types'

const EMPTY_BRIEF: MeetingBrief = { agenda: '', participants: '', myRole: '', glossary: [] }

function segment(index: number, text = `SOURCE_${index} ${'long transcript '.repeat(10)}`): TranscriptSegment {
  return {
    id: `source-${index}`,
    speaker: index % 2 === 0 ? 'S1' : 'me',
    lang: 'en',
    text,
    isFinal: true,
    startMs: index * 60_000
  }
}

function extractionFor(request: { messages: Array<{ content: string }> }) {
  const prompt = request.messages.at(-1)?.content ?? ''
  const rows = [...prompt.matchAll(/"segmentId":"([^"]+)"[^\n]*"speaker":"([^"]+)"[^\n]*"text":"([^"]+)"/gu)]
  return {
    coveredSegmentIds: rows.map((match) => match[1]),
    closures: [],
    facts: rows.map((match, index) => ({
      kind: 'point', topic: `論点${index}`, text: `${match[1]}の重要事項`, speaker: match[2],
      owner: '', due: '', importance: 2,
      evidence: [{ segmentId: match[1], quote: match[3].slice(0, 16) }]
    }))
  }
}

describe('S60 保存用議事録の入力coverage', () => {
  it('Apple FMでも原文segmentを独立chunkへ一度だけ配り、adapter切り詰めを起こさない', async () => {
    const effectivePrompts: string[] = []
    const maxPromptChars = 650
    const create = async (request: FmChatParams) => {
      const prompt = buildFmRequest(request, {
        helperSrc: '/nonexistent', helperBin: '/nonexistent', label: 'fake-apple',
        idleShutdownMs: 90_000, maxPromptChars, defaultMaxTokens: 700,
        inactivityTimeoutMs: 30_000, temperature: 0.3
      }).prompt
      effectivePrompts.push(prompt)
      return { choices: [{ message: { content: JSON.stringify(extractionFor(request)) } }] }
    }
    const generator = new MinutesGenerator({
      local: true, promptMaxChars: maxPromptChars, fastModel: 'apple-fm',
      qualityModel: 'apple-fm', minutesModel: 'apple-fm', label: 'fake-apple',
      client: { chat: { completions: { create } } }
    } as never)

    const markdown = await generator.generate(
      Array.from({ length: 8 }, (_, index) => segment(index)), EMPTY_BRIEF, 'ja', 'detailed'
    )

    expect(markdown).toContain('## 主な論点')
    for (const prompt of effectivePrompts) {
      expect(prompt).not.toContain('(前略)')
      expect(prompt).not.toContain('previous_state')
      expect(prompt.length).toBeLessThanOrEqual(maxPromptChars)
    }
    for (let i = 0; i < 8; i++) {
      expect(effectivePrompts.filter((prompt) => prompt.includes(`SOURCE_${i}`))).toHaveLength(1)
      expect(markdown).toContain(`source-${i}の重要事項`)
    }
  })

  it('詳細はlive表示の12件上限を継承せず、根拠付きの異なる20項目を全て残す', async () => {
    const create = async (request: { messages: Array<{ content: string }> }) => ({
      choices: [{ message: { content: JSON.stringify(extractionFor(request)) } }]
    })
    const generator = new MinutesGenerator({
      local: false, fastModel: 'fast', qualityModel: 'quality',
      minutesModel: 'minutes-qualified', label: 'cloud',
      client: { chat: { completions: { create } } }
    } as never)

    const markdown = await generator.generate(
      Array.from({ length: 20 }, (_, index) => segment(index, `MEETING_FACT_${index} を確認した`)),
      EMPTY_BRIEF, 'ja', 'detailed'
    )

    for (let i = 0; i < 20; i++) expect(markdown).toContain(`source-${i}の重要事項`)
  })

  it('cloudは議事録専用の必要十分modelとstrict JSON Schemaを使う', async () => {
    const requests: Array<Record<string, unknown>> = []
    const create = async (request: Record<string, unknown>) => {
      requests.push(request)
      return { choices: [{ message: { content: JSON.stringify({
        coveredSegmentIds: ['source-0'],
        closures: [],
        facts: [{
          kind: 'point', topic: '品質', text: '必要十分なモデルを使う', speaker: 'S1',
          owner: '', due: '', importance: 3,
          evidence: [{ segmentId: 'source-0', quote: '必要十分なモデル' }]
        }]
      }) } }] }
    }
    const generator = new MinutesGenerator({
      local: false, fastModel: 'fast', qualityModel: 'legacy-quality',
      minutesModel: 'gpt-5.6-terra', label: 'cloud',
      client: { chat: { completions: { create } } }
    } as never)

    await generator.generate([segment(0, '必要十分なモデルを使う')], EMPTY_BRIEF, 'ja')

    expect(requests[0]?.model).toBe('gpt-5.6-terra')
    expect(requests[0]?.response_format).toMatchObject({
      type: 'json_schema', json_schema: { strict: true }
    })
  })
})
