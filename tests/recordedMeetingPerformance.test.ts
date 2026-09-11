import { afterEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import * as harness from '../scripts/e2e/recorded-meeting-performance'
import { contentFreeCaptureState } from '../scripts/e2e/runtime-performance-observer'

const scratch: string[] = []
afterEach(() => scratch.splice(0).forEach(path => rmSync(path, { recursive: true, force: true })))
const sha = (text: string) => createHash('sha256').update(text).digest('hex')

describe('S62/S64 recorded installed-app qualification', () => {
  it('rejects late captions and natural-final stalls, including the initial and trailing gaps', () => {
    const good = { playbackStartedAt: 100_000, firstRemoteCaptionAt: 102_000,
      lastRemoteFinalAt: 155_000, maxRemoteFinalGapMs: 25_000, maxPaintDelayMs: 32 }
    expect(() => harness.assertRecordedProgress(good, 160_000)).not.toThrow()
    expect(() => harness.assertRecordedProgress({ ...good, firstRemoteCaptionAt: 90_000 }, 160_000))
      .toThrow('recorded-caption-stalled')
    expect(() => harness.assertRecordedProgress({ ...good, firstRemoteCaptionAt: 112_000 }, 160_000))
      .toThrow('recorded-caption-stalled')
    expect(() => harness.assertRecordedProgress({ ...good, lastRemoteFinalAt: 0 }, 160_000))
      .toThrow('natural-final-stalled')
    expect(() => harness.assertRecordedProgress({ ...good, lastRemoteFinalAt: 128_000 }, 160_000))
      .toThrow('natural-final-stalled')
    expect(() => harness.assertRecordedProgress({ ...good, maxRemoteFinalGapMs: 31_000 }, 160_000))
      .toThrow('natural-final-stalled')
    expect(() => harness.assertRecordedProgress({ ...good, maxPaintDelayMs: 1_001 }, 160_000))
      .toThrow('caption-paint-stalled')
  })

  it('requires live minutes throughout the hour, detects failed coverage, and rejects stale late delivery', () => {
    const start = 1_000_000, end = start + 3_600_000
    const updates = Array.from({ length: 11 }, (_, index) => ({
      generatedAt: start + (index + 1) * 300_000, receivedAt: start + (index + 1) * 300_000,
      unavailableSourceCount: 0, pointCount: 2, sourceCount: 3, invalidSourceCount: 0
    }))
    expect(() => harness.assertRecordedLiveMinutes(updates, start, end)).not.toThrow()
    expect(() => harness.assertRecordedLiveMinutes(updates.slice(0, 2), start, end)).toThrow('live-minutes-stalled')
    expect(() => harness.assertRecordedLiveMinutes(updates.map(update => ({ ...update, generatedAt: start })), start, end))
      .toThrow('live-minutes-stalled')
    expect(() => harness.assertRecordedLiveMinutes(updates.map(update => ({ ...update, unavailableSourceCount: 1 })), start, end))
      .toThrow('live-minutes-incomplete')
    expect(() => harness.assertRecordedLiveMinutes(updates.map(update => ({ ...update, sourceCount: 0 })), start, end))
      .toThrow('live-minutes-incomplete')
  })

  it('rejects a sampler that stopped during minutes or missed a large interval', () => {
    const samples = [0, 1000, 2000, 3000].map(wallMs => ({ wallMs }))
    expect(() => harness.assertRecordedSampling(null, samples, 3000)).not.toThrow()
    expect(() => harness.assertRecordedSampling(new Error('private failure text'), samples, 3000))
      .toThrow('resource-sampling-failed')
    expect(() => harness.assertRecordedSampling(null, samples, 8000)).toThrow('resource-sampling-failed')
    expect(() => harness.assertRecordedSampling(null, [{ wallMs: 0 }, { wallMs: 4000 }], 4000))
      .toThrow('resource-sampling-failed')
  })

  it('checks AEC lifetime drain and meeting-admitted STT drain independently across Stop', () => {
    const drained = contentFreeCaptureState({
      listenFlow: {
        remote: { ingestFrames: 100, sttConsumed: 100, journalDropped: 0, finalsEmitted: 2 },
        me: { ingestFrames: 98, sttConsumed: 98, journalDropped: 0, finalsEmitted: 0 }
      },
      // Two captures belong to another mic consumer outside meeting admission.
      acousticEcho: { remoteInput: 100, micInput: 100, processed: 98, rawFallback: 2 }
    })
    expect(() => harness.assertRecordedDrain(drained)).not.toThrow()
    const aecPending = structuredClone(drained); aecPending.acousticEcho!.rawFallback = 1
    expect(() => harness.assertRecordedDrain(aecPending)).toThrow('capture-drain-incomplete')
    const sttPending = structuredClone(drained); sttPending.listenFlow.me.sttConsumed = 97
    expect(() => harness.assertRecordedDrain(sttPending)).toThrow('capture-drain-incomplete')
  })

  it('binds every installed helper and base bytes to the receipt, rejecting omitted or changed files', () => {
    const resources = mkdtempSync(join(tmpdir(), 'recorded-receipt-unit-'))
    scratch.push(resources)
    const paths = ['vendor/bin/audio-feed', 'vendor/bin/audio-tap', 'vendor/bin/audio-aec',
      'vendor/bin/stt-apple', 'vendor/bin/translate-apple', 'vendor/bin/llm-apple',
      'vendor/whisper.cpp/build/bin/whisper-cli', 'vendor/whisper.cpp/build/bin/whisper-server',
      'vendor/whisper.cpp/build/bin/libwhisper.dylib']
    for (const path of paths) {
      mkdirSync(join(resources, path, '..'), { recursive: true })
      writeFileSync(join(resources, path), path)
    }
    const base = join(resources, 'base.bin'); writeFileSync(base, 'base')
    const receipt = { nativeHelpers: Object.fromEntries(paths.map(path => [path, sha(path)])),
      baseModelSha256: sha('base'), baseModelBytes: 4 }
    expect(() => harness.assertRecordedAssets(resources, base, receipt)).not.toThrow()
    const omitted = structuredClone(receipt); delete omitted.nativeHelpers[paths[0]]
    expect(() => harness.assertRecordedAssets(resources, base, omitted)).toThrow('installed-native-mismatch')
    writeFileSync(join(resources, paths[0]), 'changed')
    expect(() => harness.assertRecordedAssets(resources, base, receipt)).toThrow('installed-native-mismatch')
    writeFileSync(join(resources, paths[0]), paths[0]); writeFileSync(base, 'large')
    expect(() => harness.assertRecordedAssets(resources, base, receipt)).toThrow('base-model-mismatch')
  })

  it('only emits closed failure codes, never an arbitrary word-shaped provider message', () => {
    expect(harness.recordedFailureCode(new Error('minutes-incomplete'))).toBe('minutes-incomplete')
    expect(harness.recordedFailureCode(new Error('confidential-project-title'))).toBe('recorded-performance-error')
  })

  it('rejects a nonempty notice or invented citation as completed minutes without emitting text', () => {
    const valid = harness.assessRecordedMinutes('会議の要点。 <!-- sources: final-1 -->', ['final-1'])
    expect(valid).toMatchObject({ incomplete: false, citedFinalCount: 1, invalidReferenceCount: 0 })
    expect(harness.assessRecordedMinutes('> 確定発言がないため、議事録を生成できません。', ['final-1']).incomplete).toBe(true)
    expect(harness.assessRecordedMinutes('議事詳細 <!-- sources: unknown-final -->', ['final-1']).incomplete).toBe(true)
    expect(harness.assessRecordedMinutes('# 議事詳細\n<!-- sources: final-1 -->', ['final-1']).incomplete).toBe(true)
    expect(harness.assessRecordedMinutes('最終整理は一部未完了 <!-- sources: final-1 -->', ['final-1']).incomplete).toBe(true)
    expect(JSON.stringify(valid)).not.toContain('会議の要点')
    expect(JSON.stringify(valid)).not.toContain('final-1')
  })
})
