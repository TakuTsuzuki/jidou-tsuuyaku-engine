import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { performance } from 'node:perf_hooks'
import { describe, expect, it, vi } from 'vitest'
import { config } from '../src/main/config'
import { pcm16ToWav } from '../src/shared/wav'
import {
  CorpusContractError,
  classifyFinals,
  evaluateScenario,
  framePcmExact,
  framingIsExact,
  loadAndValidateCorpus,
  parseLocalCorpusManifest,
  playPair,
  restorePreAecMic,
  runAecReplay,
  sha256,
  transcriptDigest,
  translationDigest,
  type CorpusScenarioExpectation,
  type ReplayFinal,
  type ScenarioMetrics
} from '../scripts/local-corpus-replay-lib'

function tone(durationMs: number, frequency: number): Buffer {
  const samples = new Int16Array((16_000 * durationMs) / 1_000)
  for (let index = 0; index < samples.length; index++) {
    samples[index] = Math.round(Math.sin((2 * Math.PI * frequency * index) / 16_000) * 4_000)
  }
  return Buffer.from(samples.buffer)
}

function fakeAecBinary(): string {
  const dir = mkdtempSync(join(tmpdir(), 'fake-aec-'))
  const source = join(dir, 'fake-aec.cjs')
  writeFileSync(source, `
const fs = require('node:fs')
const input = fs.readFileSync(0)
const packetBytes = 3216
const output = []
process.stderr.write(JSON.stringify({ ok: true, protocol: 'jido.audio-aec.protocol.v1' }) + '\\n')
for (let offset = 0; offset < input.length; offset += packetBytes) {
  const header = Buffer.from(input.subarray(offset, offset + 16))
  header.write('JAO1')
  output.push(header, input.subarray(offset + 1616, offset + packetBytes))
}
process.stdout.write(Buffer.concat(output))
`)
  const bin = join(dir, 'fake-aec')
  writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${source}"\n`)
  chmodSync(bin, 0o755)
  return bin
}

function corpusFixture(): {
  workspace: string
  corpus: string
  manifestPath: string
  mePath: string
} {
  const workspace = mkdtempSync(join(tmpdir(), 'local-corpus-workspace-'))
  const corpusParent = join(workspace, '.local-audio-corpus')
  const corpus = join(corpusParent, 'owner-regression-v1')
  const docs = join(workspace, 'docs')
  mkdirSync(corpusParent, { mode: 0o700 })
  mkdirSync(corpus, { mode: 0o700 })
  mkdirSync(docs)
  const wav = Buffer.from(pcm16ToWav(new Int16Array(800).fill(100), 16_000))
  const remotePath = join(corpus, 'case.remote.wav')
  const mePath = join(corpus, 'case.me.wav')
  writeFileSync(remotePath, wav, { mode: 0o600 })
  writeFileSync(mePath, wav, { mode: 0o600 })
  const value = manifest()
  const files = value.files as Array<Record<string, unknown>>
  for (const file of files) {
    file.sha256 = sha256(wav)
    file.durationMs = 50
  }
  const manifestPath = join(docs, 'manifest.json')
  writeFileSync(manifestPath, `${JSON.stringify(value)}\n`)
  writeFileSync(join(workspace, '.gitignore'), '.local-audio-corpus/\n')
  expect(spawnSync('git', ['init', '-q'], { cwd: workspace }).status).toBe(0)
  expect(spawnSync('git', ['add', '.gitignore', 'docs/manifest.json'], { cwd: workspace }).status)
    .toBe(0)
  return { workspace, corpus, manifestPath, mePath }
}

function manifest(): Record<string, unknown> {
  const digest = '0'.repeat(64)
  const count = { min: 0 }
  return {
    schemaVersion: 1,
    corpusId: 'owner-regression-v1',
    authority: {
      profile: 'owner-explicit-consent-local-development',
      retention: 'owner-explicit-delete-only',
      externalTransmission: 'forbidden',
      gitTracking: 'forbidden'
    },
    format: { sampleRate: 16_000, channels: 1 },
    pipeline: {
      aecProtocol: 'jido.audio-aec.protocol.v1', sttLaneGain: 6, meVadAbsMinRms: 500
    },
    files: [
      {
        id: 'case.remote', file: 'case.remote.wav', track: 'remote', sha256: digest,
        sampleRate: 16_000, channels: 1, durationMs: 1,
        captureStage: 'system-tap-16k-v1', appliedGain: 1,
        clippingIrreversibility: 'none-introduced-by-capture-stage'
      },
      {
        id: 'case.me', file: 'case.me.wav', track: 'me', sha256: digest,
        sampleRate: 16_000, channels: 1, durationMs: 1,
        captureStage: 'post-stt-gain-v1', appliedGain: 6,
        clippingIrreversibility: 'possible-and-unrecoverable-after-int16-saturation'
      }
    ],
    scenarios: [{
      id: 'case', remoteFileId: 'case.remote', meFileId: 'case.me',
      languages: {
        remote: 'auto', me: 'ja', remoteTranslationTarget: 'ja', meTranslationTarget: 'en'
      },
      frameCadenceMs: { remote: 50, me: 50, reframeChecks: [20, 50] },
      expected: {
        remoteAccepted: count, meAccepted: count, meEchoDropped: count,
        remoteTranslations: count, meTranslations: count,
        maxSttFinalLatencyMs: 1, maxTranslationRequestLatencyMs: 1,
        maxAecProcessingLatencyMs: 1,
        maxDroppedFrames: 0,
        maxProcessLeaks: 0,
        maxTranslationFailures: 0,
        maxAecDroppedFrames: 0,
        legacySaturatedSamples: 0,
        digests: {
          remoteTranscriptSha256: null, meTranscriptSha256: null,
          remoteTranslationSha256: null, meTranslationSha256: null,
          aecInputSha256: null, meSttInputSha256: null
        }
      }
    }]
  }
}

describe('S63 local corpus contract', () => {
  it('allowlist外の本文・URL fieldをmanifestから拒否する', () => {
    expect(parseLocalCorpusManifest(manifest()).corpusId).toBe('owner-regression-v1')
    const contaminated = manifest()
    contaminated.sourceUrl = 'forbidden-location'
    expect(() => parseLocalCorpusManifest(contaminated)).toThrowError(CorpusContractError)
  })

  it('legacy post-gain micを1/6で安全にAEC入力へ戻し、飽和の不可逆性を計数する', () => {
    const parsed = parseLocalCorpusManifest(manifest())
    const mic = parsed.files.find((entry) => entry.track === 'me')!
    const captured = Buffer.alloc(8)
    for (const [index, sample] of [32767, -32768, 600, -600].entries()) {
      captured.writeInt16LE(sample, index * 2)
    }
    const restored = restorePreAecMic(captured, mic)
    expect([...new Int16Array(
      restored.pcm.buffer,
      restored.pcm.byteOffset,
      restored.pcm.byteLength / 2
    )]).toEqual([5461, -5461, 100, -100])
    expect(restored.legacySaturatedSamples).toBe(2)
    expect([...new Int16Array(captured.buffer, captured.byteOffset, captured.byteLength / 2)])
      .toEqual([32767, -32768, 600, -600])
  })

  it('legacy captureの二重gainとgain省略をlineage mismatchとして拒否する', () => {
    for (const appliedGain of [1, 36]) {
      const invalid = manifest()
      ;((invalid.files as Array<Record<string, unknown>>)[1]).appliedGain = appliedGain
      expect(() => parseLocalCorpusManifest(invalid)).toThrowError(CorpusContractError)
    }
  })

  it('release digestを重複なし1〜4個のexact SHA-256 allowlistに閉じる', () => {
    const valid = manifest()
    const expected = ((valid.scenarios as Array<Record<string, unknown>>)[0]
      .expected as Record<string, unknown>)
    const digests = expected.digests as Record<string, unknown>
    digests.remoteTranscriptSha256 = ['1'.repeat(64), '2'.repeat(64)]
    expect(parseLocalCorpusManifest(valid).scenarios[0].expected.digests.remoteTranscriptSha256)
      .toEqual(['1'.repeat(64), '2'.repeat(64)])

    for (const rejected of [[], ['1'.repeat(64), '1'.repeat(64)], Array(5).fill('1'.repeat(64)), ['*']]) {
      const invalid = manifest()
      const invalidExpected = ((invalid.scenarios as Array<Record<string, unknown>>)[0]
        .expected as Record<string, unknown>)
      ;(invalidExpected.digests as Record<string, unknown>).remoteTranscriptSha256 = rejected
      expect(() => parseLocalCorpusManifest(invalid)).toThrowError(CorpusContractError)
    }
  })

  it('実AEC protocolのexact pairだけを受理し、AEC後に6倍gainを一度だけ適用する', () => {
    const parsed = parseLocalCorpusManifest(manifest())
    const mic = parsed.files.find((entry) => entry.track === 'me')!
    const remote = Buffer.alloc(1_600)
    const captured = Buffer.alloc(1_600)
    for (let offset = 0; offset < captured.byteLength; offset += 2) {
      captured.writeInt16LE(600, offset)
    }
    const replay = runAecReplay({
      aecBin: fakeAecBinary(),
      remotePcm: remote,
      capturedMicPcm: captured,
      micEntry: mic,
      timeoutMs: 5_000
    })
    expect(replay.inputFrames).toBe(1)
    expect(replay.outputFrames).toBe(1)
    expect(replay.droppedFrames).toBe(0)
    expect(replay.meSttPcm.readInt16LE(0)).toBe(600)
    expect(replay.meSttPcm.equals(captured)).toBe(true)
  })

  it('raw権限とSHA-256の変更をfail closedにし、rawをGit追跡しない', () => {
    const fixture = corpusFixture()
    expect(loadAndValidateCorpus(
      fixture.workspace,
      fixture.corpus,
      fixture.manifestPath
    ).manifest.corpusId).toBe('owner-regression-v1')
    chmodSync(fixture.mePath, 0o644)
    expect(() => loadAndValidateCorpus(fixture.workspace, fixture.corpus, fixture.manifestPath))
      .toThrowError(CorpusContractError)
    chmodSync(fixture.mePath, 0o600)
    const changed = readFileSync(fixture.mePath)
    changed[changed.byteLength - 1] ^= 1
    writeFileSync(fixture.mePath, changed)
    expect(() => loadAndValidateCorpus(fixture.workspace, fixture.corpus, fixture.manifestPath))
      .toThrowError(CorpusContractError)
    const tracked = spawnSync('git', ['ls-files', '--', '.local-audio-corpus'], {
      cwd: fixture.workspace,
      encoding: 'utf8'
    })
    expect(tracked.stdout.trim()).toBe('')
  })

  it('179.05秒PCMを20ms/50msどちらでも末尾を捨てずbyte-exactに復元する', () => {
    const pcm = Buffer.alloc(16_000 * 2 * 179.05, 7)
    for (const cadence of [20, 50] as const) {
      const frames = framePcmExact(pcm, 16_000, cadence)
      expect(Buffer.concat(frames).equals(pcm)).toBe(true)
      expect(framingIsExact(pcm, 16_000, cadence)).toBe(true)
    }
    expect(framePcmExact(pcm, 16_000, 20).at(-1)?.byteLength).toBe(320)
  })

  it('同期したスピーカー漏れをmeから除き、独立したme発話を残す', () => {
    const remotePcm = tone(2_000, 440)
    const mePcm = Buffer.concat([remotePcm.subarray(0, remotePcm.byteLength / 2), tone(1_000, 660)])
    const finals: ReplayFinal[] = [
      { track: 'remote', id: 'r0', text: 'synthetic alpha', lang: 'en', startMs: 0, endMs: 1_000, observedAtMs: 1_100 },
      { track: 'me', id: 'm0', text: 'synthetic alpha', lang: 'en', startMs: 0, endMs: 1_000, observedAtMs: 1_150 },
      { track: 'me', id: 'm1', text: '合成ベータ', lang: 'ja', startMs: 1_000, endMs: 2_000, observedAtMs: 2_100 }
    ]
    const result = classifyFinals({
      finals, remotePcm, mePcm, sampleRate: 16_000, myLanguage: 'ja', meetingLanguage: 'auto',
      arbiter: config.listen.logArbiter,
      echo: {
        containmentThreshold: config.listen.logArbiter.containmentThreshold,
        alignmentToleranceMs: config.listen.crossLaneEcho.alignmentToleranceMs,
        maxAcousticChecks: config.listen.crossLaneEcho.maxAcousticChecks
      },
      correlation: {
        sampleRate: 16_000,
        threshold: config.listen.crossLaneEcho.pcmCorrelationThreshold,
        maxLagMs: config.listen.crossLaneEcho.maxCorrelationLagMs,
        lagStepMs: config.listen.crossLaneEcho.correlationLagStepMs,
        downsampleFactor: config.listen.crossLaneEcho.correlationDownsampleFactor,
        minEvidenceMs: config.listen.crossLaneEcho.minCorrelationEvidenceMs,
        maxEvidenceMs: config.listen.crossLaneEcho.maxCorrelationEvidenceMs
      }
    })
    expect(result.remoteAccepted.map((event) => event.id)).toEqual(['r0'])
    expect(result.meAccepted.map((event) => event.id)).toEqual(['m1'])
    expect(result.meEchoDropped).toBe(1)
  })

  it('owner releaseは未設定digestをRED、probeは実測可能として区別する', () => {
    const emptyTranscript = transcriptDigest([])
    const emptyTranslation = translationDigest([])
    const metrics: ScenarioMetrics = {
      scenarioId: 'case', durationMs: 1, remoteFrames: 1, meFrames: 1,
      remoteAccepted: 0, meAccepted: 0, meEchoDropped: 0,
      remoteTranslations: 0, meTranslations: 0,
      maxSttFinalLatencyMs: 0, maxTranslationRequestLatencyMs: 0,
      aecInputFrames: 1, aecOutputFrames: 1, aecDroppedFrames: 0,
      aecProcessingLatencyMs: 0, legacySaturatedSamples: 0,
      meVadAbsMinRms: 500,
      maxCadenceDriftMs: 0, clockSkewMs: 0, droppedFrames: 0, processLeaks: 0,
      translationFailures: 0,
      reframe20Exact: true, reframe50Exact: true,
      digests: {
        remoteTranscriptSha256: emptyTranscript, meTranscriptSha256: emptyTranscript,
        remoteTranslationSha256: emptyTranslation, meTranslationSha256: emptyTranslation,
        aecInputSha256: sha256('aec'), meSttInputSha256: sha256('me-stt')
      }
    }
    const expected = (parseLocalCorpusManifest(manifest()).scenarios[0]
      .expected as CorpusScenarioExpectation)
    expect(evaluateScenario(metrics, expected, false)).toEqual([])
    expect(evaluateScenario(metrics, expected, true)).toEqual([
      'digest_unset_remoteTranscriptSha256', 'digest_unset_meTranscriptSha256',
      'digest_unset_remoteTranslationSha256', 'digest_unset_meTranslationSha256',
      'digest_unset_aecInputSha256', 'digest_unset_meSttInputSha256'
    ])
    expect(sha256('stable')).toMatch(/^[a-f0-9]{64}$/u)
  })

  it('試験装置の送出タイミング(cadence/clock skew)は記録だけで、品質の項目は落とす', () => {
    const expected = parseLocalCorpusManifest(manifest()).scenarios[0].expected
    const metrics: ScenarioMetrics = {
      scenarioId: 'case', durationMs: 1, remoteFrames: 1, meFrames: 1,
      remoteAccepted: 0, meAccepted: 0, meEchoDropped: 0,
      remoteTranslations: 0, meTranslations: 0,
      maxSttFinalLatencyMs: 0, maxTranslationRequestLatencyMs: 0,
      aecInputFrames: 1, aecOutputFrames: 1, aecDroppedFrames: 0,
      aecProcessingLatencyMs: 0, legacySaturatedSamples: 0,
      meVadAbsMinRms: 500,
      // 高負荷の実測(2026-09-30)を超える値でも、試験装置のタイミングだけではREDにしない。
      maxCadenceDriftMs: 600, clockSkewMs: 29.5, droppedFrames: 0, processLeaks: 0,
      translationFailures: 0,
      reframe20Exact: true, reframe50Exact: true,
      digests: {
        remoteTranscriptSha256: 'a'.repeat(64), meTranscriptSha256: 'a'.repeat(64),
        remoteTranslationSha256: 'a'.repeat(64), meTranslationSha256: 'a'.repeat(64),
        aecInputSha256: 'a'.repeat(64), meSttInputSha256: 'a'.repeat(64)
      }
    }
    expect(evaluateScenario(metrics, expected, false)).toEqual([])
    expect(evaluateScenario(
      { ...metrics, droppedFrames: 1, translationFailures: 1, maxSttFinalLatencyMs: 2 },
      expected,
      false
    )).toEqual(['stt_latency', 'dropped_frames', 'translation_failures'])
  })

  it.each(['maxClockSkewMs', 'maxCadenceDriftMs'])(
    'manifestに試験装置タイミングの上限(%s)を書けない(閉shape)',
    (key) => {
      const withLegacyThreshold = manifest()
      const scenarios = withLegacyThreshold.scenarios as Array<{ expected: Record<string, unknown> }>
      scenarios[0].expected[key] = 5
      expect(() => parseLocalCorpusManifest(withLegacyThreshold))
        .toThrowError('manifest_scenario_expected_fields')
    }
  )
})


describe('S63-3: replayのclock skewは同じ音声offsetの入力受付差', () => {
  it.each([
    { name: '両laneの受付が一致', remoteWorkMs: 0, meWorkMs: 0, expectedSkewMs: 0 },
    { name: 'meの受付後の処理時間をskewへ混ぜない', remoteWorkMs: 0, meWorkMs: 12, expectedSkewMs: 0 },
    { name: 'remoteの処理でmeの受付が遅れた分を見落とさない', remoteWorkMs: 12, meWorkMs: 0, expectedSkewMs: 12 }
  ])('$name', async ({ remoteWorkMs, meWorkMs, expectedSkewMs }) => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    vi.spyOn(performance, 'now').mockImplementation(() => Date.now())
    try {
      const admittedAt: Record<'remote' | 'me', number[]> = { remote: [], me: [] }
      const session = (lane: 'remote' | 'me', workMs: number) => ({
        sendAudio: () => {
          admittedAt[lane].push(Date.now())
          vi.setSystemTime(Date.now() + workMs)
        },
        close: async () => {}
      })
      const scenario = parseLocalCorpusManifest(manifest()).scenarios[0]
      // OWNER silent-near-endと同じ20/50ms。最初のframeは同一offsetで受付する。
      const playback = playPair(
        { ...scenario, frameCadenceMs: { remote: 20, me: 50, reframeChecks: [20, 50] } },
        session('remote', remoteWorkMs), session('me', meWorkMs),
        Buffer.alloc(3_200), Buffer.alloc(3_200)
      )
      await vi.runAllTimersAsync()
      const result = await playback
      expect(Math.abs(admittedAt.remote[0] - admittedAt.me[0])).toBe(expectedSkewMs)
      expect(result.maxClockSkewMs).toBe(expectedSkewMs)
      expect(result).toMatchObject({ durationMs: 100, remoteFrames: 5, meFrames: 2, droppedFrames: 0 })
    } finally {
      vi.restoreAllMocks()
      vi.useRealTimers()
    }
  })
})
