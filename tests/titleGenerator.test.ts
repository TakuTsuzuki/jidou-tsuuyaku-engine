import { describe, expect, it, vi } from 'vitest'
import type { Llm } from '../src/main/pipeline/llm'
import { generateMeetingTitle } from '../src/main/pipeline/minutes/TitleGenerator'
import { buildFmRequest } from '../src/main/pipeline/appleFm'
import { config } from '../src/main/config'

const brief = { agenda: '', participants: '', myRole: '', glossary: [] }

describe('S31-4: local meeting titles', () => {
  it('長い発言を含む長時間会議でもApple FMの入力上限を超えない', async () => {
    const create = vi.fn(async (request) => {
      const converted = buildFmRequest(request, config.appleFm)
      expect(converted.prompt).toContain('topic0')
      expect(converted.prompt).toContain('topic99')
      expect(converted.system).toContain('中文')
      return { choices: [{ message: { content: '产品发布计划' } }] }
    })
    const llm = { local: true, fastModel: 'apple-fm', client: { chat: { completions: { create } } } } as unknown as Llm
    const segments = Array.from({ length: 100 }, (_, i) => ({
      id: String(i), speaker: 'S1', lang: 'en' as const, isFinal: true, startMs: i,
      text: `topic${i} ` + 'long meeting discussion '.repeat(1000)
    }))
    expect(await generateMeetingTitle(llm, segments, brief, 'zh')).toBe('产品发布计划')
    expect(create).toHaveBeenCalledTimes(1)
  })
})
