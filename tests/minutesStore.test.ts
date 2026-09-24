import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readMinutes, writeMinutes, type MinutesFile } from '../src/main/minutesStore'

const directories: string[] = []

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })))
})

describe('S74-1(v2) minutes.json store', () => {
  it('tmp+rename で構造化議事録を往復する', async () => {
    const sessionDir = await mkdtemp(join(tmpdir(), 'minutes-store-'))
    directories.push(sessionDir)
    const value: MinutesFile = {
      formatVersion: 2,
      structured: {
        sections: [{ title: '交付方案', summaries: ['周五交付。'], synopses: [], evidenceIds: ['E1'], details: [] }],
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

  it('v1 は record を捨て structured だけを v2 として読む', async () => {
    const sessionDir = await mkdtemp(join(tmpdir(), 'minutes-store-'))
    directories.push(sessionDir)
    await writeFile(join(sessionDir, 'minutes.json'), JSON.stringify({
      formatVersion: 1,
      record: { state: 'linked', revision: 9, inputHash: 'legacy' },
      structured: null,
      generatedAt: '2026-09-21T00:00:00.000Z'
    }))
    expect(await readMinutes(sessionDir)).toEqual({
      formatVersion: 2, structured: null, generatedAt: '2026-09-21T00:00:00.000Z'
    })
  })
})
