import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { IPC } from '../src/shared/ipc'

const read = (path: string): string => readFileSync(join(process.cwd(), path), 'utf8')

describe('T124 renderer resync IPC', () => {
  it('全push状態のpull APIを公開してもM2R許可リストはIPC定義から導出する', () => {
    expect(IPC.R2M).toMatchObject({
      STATUS_GET: 'app:status-get',
      SPEAK_STATE_GET: 'speak:state-get',
      LIVE_MINUTES_GET: 'listen:live-minutes-get'
    })

    const preload = read('src/preload/index.ts')
    expect(preload).toContain('getSpeakState: (): Promise<SpeakState>')
    expect(preload).toContain('getLiveMinutes: (): Promise<LiveMinutes | null>')
    expect(preload).toContain('const valid = Object.values(IPC.M2R) as string[]')
    expect(preload).not.toMatch(/const valid = \[[\s\S]*IPC\.M2R/u)
  })
})
