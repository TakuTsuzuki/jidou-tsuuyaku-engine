import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import * as harness from '../scripts/e2e/recorded-meeting-performance'
import { contentFreeCaptureState } from '../scripts/e2e/runtime-performance-observer'

const scratch: string[] = []
afterEach(() => { scratch.splice(0).forEach(path => rmSync(path, { recursive: true, force: true })); vi.unstubAllGlobals(); vi.useRealTimers() })
const sha = (text: string) => createHash('sha256').update(text).digest('hex')

describe('S62/S64 recorded installed-app qualification', () => {
  function translationObserver() {
    vi.useFakeTimers(); vi.setSystemTime(1000)
    const handlers = new Map<string, (event: any) => void>(), frames: FrameRequestCallback[] = []
    const rows = new Map<string, string[]>(), state: any = { segments: new Map() }
    vi.stubGlobal('window', { __recordedPerf: state, cockpit: { on: (name: string, handler: (event: any) => void) => handlers.set(name, handler) } })
    vi.stubGlobal('CSS', { escape: (text: string) => text })
    vi.stubGlobal('document', { querySelector: (selector: string) => ({ querySelectorAll: () =>
      (rows.get(selector.match(/data-seg-id="([^"]+)"/u)![1]) ?? []).map(textContent => ({ textContent })) }) })
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.push(callback); return frames.length })
    harness.installRecordedTranslationObservation({ transcript: 'transcript', remove: 'remove', translation: 'translation' })
    return { state, rows, frames, handlers,
      final(id: string, text = 'public original') {
        const segment = { id, text, speaker: 'S1', isFinal: true }
        state.segments.set(id, segment); handlers.get('transcript')!(segment)
      },
      translate(id: string, done: boolean) {
        Object.assign(state.segments.get(id), { translations: { ja: '公開された訳文' },
          translationStates: { ja: done ? 'done' : 'running' }, translationOutcomes: { ja: { kind: 'translated' } } })
        handlers.get('translation')!({ segmentId: id, lang: 'ja', text: '公開された訳文' })
      },
      paint() { const batch = frames.splice(0); batch.forEach(callback => callback(0)) }
    }
  }

  it('Stop後に全訳が揃う場合も会議中の30秒超未完了を拒否し、二段描画後だけ年齢を記録する', () => {
    const observation = translationObserver()
    observation.final('public-id')
    vi.setSystemTime(31_001)
    expect(() => harness.assertRecordedTranslationProgress(observation.state.translationProgress())).toThrow('recorded-translation-stalled')
    observation.rows.set('public-id', ['公開された訳文'])
    observation.translate('public-id', true)
    observation.paint()
    expect(observation.state.translationProgress().pendingFinals).toBe(1)
    observation.paint()
    const progress = observation.state.translationProgress()
    expect(progress).toMatchObject({ pendingFinals: 0, firstPaintedCount: 1, finalPaintedCount: 1,
      maxFirstPaintAgeMs: 30_001, maxFinalPaintAgeMs: 30_001 })
    expect(JSON.stringify(progress)).not.toContain('public-id')
    expect(JSON.stringify(progress)).not.toContain('訳文')
  })

  it('一部だけ永久pendingを検出し、訳と異なる行は初出/確定描画として数えない', () => {
    const observation = translationObserver()
    observation.final('a'); observation.final('b')
    observation.rows.set('a', ['別の本文'])
    observation.translate('a', false); observation.paint(); observation.paint()
    expect(observation.state.translationProgress().firstPaintedCount).toBe(0)
    vi.setSystemTime(2000)
    observation.rows.set('a', ['公開された訳文'])
    observation.translate('a', false); observation.paint(); observation.paint()
    vi.setSystemTime(2200)
    observation.translate('a', true); observation.paint(); observation.paint()
    vi.setSystemTime(31_001)
    expect(observation.state.translationProgress()).toMatchObject({ pendingFinals: 1, maxFirstPaintAgeMs: 1000, maxFinalPaintAgeMs: 1200 })
    expect(() => harness.assertRecordedTranslationProgress(observation.state.translationProgress())).toThrow('recorded-translation-stalled')
  })

  it('同文再通知で期限を延ばさず、訂正だけ再計測し、旧描画callbackや撤回を残さない', () => {
    const observation = translationObserver()
    observation.final('a')
    vi.setSystemTime(30_000); observation.final('a')
    vi.setSystemTime(31_001)
    expect(() => harness.assertRecordedTranslationProgress(observation.state.translationProgress())).toThrow('recorded-translation-stalled')
    observation.rows.set('a', ['公開された訳文'])
    observation.translate('a', true); observation.paint() // second rAF remains from old source
    observation.final('a', 'corrected public original'); observation.paint()
    expect(observation.state.translationProgress()).toMatchObject({ pendingFinals: 1, oldestPendingAgeMs: 0, finalPaintedCount: 0 })
    observation.handlers.get('remove')!({ id: 'a' })
    expect(observation.state.translationProgress()).toMatchObject({ pendingFinals: 0, trackedFinals: 0 })
  })

  it('原文訂正に旧done訳が残っても、新しい訳本文イベントまで確定描画と数えない', () => {
    const observation = translationObserver()
    observation.final('a')
    observation.rows.set('a', ['公開された訳文'])
    observation.translate('a', true); observation.paint(); observation.paint()
    vi.setSystemTime(2000)
    const corrected = { ...observation.state.segments.get('a'), text: 'corrected public original' }
    observation.state.segments.set('a', corrected)
    observation.handlers.get('transcript')!(corrected)
    observation.paint(); observation.paint()
    expect(observation.state.translationProgress()).toMatchObject({ pendingFinals: 1, finalPaintedCount: 1 })
    // A state-only event cannot prove that the old text belongs to this revision.
    observation.handlers.get('translation')!({ segmentId: 'a', lang: 'ja', state: 'done' })
    observation.paint(); observation.paint()
    vi.setSystemTime(32_001)
    expect(() => harness.assertRecordedTranslationProgress(observation.state.translationProgress())).toThrow('recorded-translation-stalled')
    observation.translate('a', true); observation.paint(); observation.paint()
    expect(observation.state.translationProgress()).toMatchObject({ pendingFinals: 0, finalPaintedCount: 2, maxFinalPaintAgeMs: 30_001 })
  })
  function diagnosticApp() {
    const dir = mkdtempSync('/private/tmp/recorded-diagnostic-unit-'); scratch.push(dir)
    const app = join(dir, '自動通訳くん.app')
    const binary = join(app, 'Contents/MacOS/自動通訳くん')
    mkdirSync(join(binary, '..'), { recursive: true })
    writeFileSync(binary, 'public fake executable')
    mkdirSync(join(app, 'Contents/Resources'), { recursive: true })
    writeFileSync(join(app, 'Contents/Resources/app.asar'), 'public fake asar')
    return { app, binary, receipt: { diagnosticAppPath: app, releaseGate: 'RED', artifactPurpose: 'diagnostic-only' } }
  }

  it('既存installed経路を維持し、明示的なRED診断receiptだけでtmp appを選ぶ', () => {
    const normal = harness.recordedAppArtifact({ asarSha256: sha('public') })
    expect(normal).toMatchObject({ binary: '/Applications/自動通訳くん.app/Contents/MacOS/自動通訳くん', diagnosticOnly: false })
    const fixture = diagnosticApp()
    expect(harness.recordedAppArtifact(fixture.receipt)).toEqual({ binary: fixture.binary,
      asar: join(fixture.app, 'Contents/Resources/app.asar'), diagnosticOnly: true })
  })

  it('不完全な診断receipt、相対path、app以外、tmp外へのsymlinkを拒否する', () => {
    const fixture = diagnosticApp()
    for (const receipt of [
      { ...fixture.receipt, releaseGate: 'PASS' }, { ...fixture.receipt, releaseGate: undefined },
      { releaseGate: 'RED', artifactPurpose: 'diagnostic-only' },
      { ...fixture.receipt, artifactPurpose: 'release' }, { ...fixture.receipt, diagnosticAppPath: null },
      { ...fixture.receipt, diagnosticAppPath: 'relative.app' },
      { ...fixture.receipt, diagnosticAppPath: fixture.app + '/Contents' }
    ]) expect(() => harness.recordedAppArtifact(receipt)).toThrow('diagnostic-artifact-invalid')
    const escaped = join(fixture.app, '..', 'escape.app')
    const externalRoot = mkdtempSync(join(process.cwd(), '.recorded-diagnostic-unit-')); scratch.push(externalRoot)
    const externalApp = join(externalRoot, 'outside.app')
    mkdirSync(join(externalApp, 'Contents/MacOS'), { recursive: true })
    writeFileSync(join(externalApp, 'Contents/MacOS/自動通訳くん'), 'public fake executable')
    symlinkSync(externalApp, escaped)
    expect(() => harness.recordedAppArtifact({ ...fixture.receipt, diagnosticAppPath: escaped })).toThrow('diagnostic-artifact-invalid')
    expect(realpathSync(escaped)).toBe(realpathSync(externalApp))
  })

  it('診断appの固定実行ファイルがbundle外を指す場合は拒否する', () => {
    const fixture = diagnosticApp()
    const outside = join(fixture.app, '..', 'outside-binary')
    writeFileSync(outside, 'public fake executable')
    rmSync(fixture.binary)
    symlinkSync(outside, fixture.binary)
    expect(() => harness.recordedAppArtifact(fixture.receipt)).toThrow('diagnostic-artifact-invalid')
  })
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
      whisperModelSha256: sha('base'), whisperModelBytes: 4 }
    expect(() => harness.assertRecordedAssets(resources, base, receipt)).not.toThrow()
    const omitted = structuredClone(receipt); delete omitted.nativeHelpers[paths[0]]
    expect(() => harness.assertRecordedAssets(resources, base, omitted)).toThrow('installed-native-mismatch')
    writeFileSync(join(resources, paths[0]), 'changed')
    expect(() => harness.assertRecordedAssets(resources, base, receipt)).toThrow('installed-native-mismatch')
    writeFileSync(join(resources, paths[0]), paths[0]); writeFileSync(base, 'large')
    expect(() => harness.assertRecordedAssets(resources, base, receipt)).toThrow('whisper-model-mismatch')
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
