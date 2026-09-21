import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { minutesInputHash, readMinutes, writeMinutes, type MinutesFile } from '../src/main/minutesStore'
import { transition, type NoteRecord } from '../src/shared/minutesRecord'

const directories: string[] = []

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })))
})

describe('S74-1 minutes.json store', () => {
  it('tmp+rename で構造化議事録を往復する', async () => {
    const sessionDir = await mkdtemp(join(tmpdir(), 'minutes-store-'))
    directories.push(sessionDir)
    const value: MinutesFile = {
      formatVersion: 1,
      record: { state: 'generated', revision: 1, inputHash: 'hash-zh' },
      structured: {
        sections: [{ title: '交付方案', summaries: ['周五交付。'], evidenceIds: ['E1'], details: [] }],
        actions: [{ text: '确认交付内容。', speaker: 'S1', speakerInferred: false, owner: 'S1', ownerInferred: false, deadline: '周五', deadlineInferred: false, evidenceIds: ['E1'] }],
        decisions: [], questions: [], participants: [], evidenceIds: ['E1']
      },
      generatedAt: '2026-09-21T00:00:00.000Z'
    }

    await writeMinutes(sessionDir, value)

    expect(await readMinutes(sessionDir)).toEqual(value)
    expect(JSON.parse(await readFile(join(sessionDir, 'minutes.json'), 'utf8'))).toEqual(value)
  })

  it('破損時は警告し null を返す', async () => {
    const sessionDir = await mkdtemp(join(tmpdir(), 'minutes-store-'))
    directories.push(sessionDir)
    await writeFile(join(sessionDir, 'minutes.json'), '{broken', 'utf8')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)

    expect(await readMinutes(sessionDir)).toBeNull()
    expect(warn).toHaveBeenCalledOnce()
    warn.mockRestore()
  })

  it('確定 segment ID 列・言語・粒度・brief から安定した inputHash を作る', () => {
    const segments = [
      { id: 'later', speaker: 'S1', lang: 'zh' as const, text: '二', isFinal: true, startMs: 2 },
      { id: 'draft', speaker: 'S1', lang: 'zh' as const, text: '未確定', isFinal: false, startMs: 1 },
      { id: 'first', speaker: 'S1', lang: 'zh' as const, text: '一', isFinal: true, startMs: 0 }
    ]
    const brief = { agenda: '计划', participants: '', myRole: '', glossary: [] }
    const hash = minutesInputHash(segments, 'zh', 'detailed', brief)
    const record: NoteRecord = { state: 'generated', revision: 3, inputHash: hash }

    const repeatedHash = minutesInputHash([...segments].reverse(), 'zh', 'detailed', brief)
    expect(repeatedHash).toBe(hash)
    expect(transition(record, { type: 'generated', inputHash: repeatedHash })).toBe(record)
    expect(minutesInputHash(segments, 'ja', 'detailed', brief)).not.toBe(hash)
    expect(minutesInputHash(segments, 'zh', 'concise', brief)).not.toBe(hash)
    expect(minutesInputHash(segments, 'zh', 'detailed', { ...brief, agenda: '新计划' })).not.toBe(hash)
  })
})
