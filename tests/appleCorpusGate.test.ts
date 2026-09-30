import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  decideAppleGate,
  evaluateAppleScenario,
  matchBaselineScenarios,
  missingApplePrerequisite,
  parseAppleBaseline,
  percentile,
  type AppleGateProbe,
  type AppleScenarioMetrics
} from '../scripts/apple-corpus-replay-lib'
import { evaluateScenario } from '../scripts/local-corpus-replay-lib'

const DIGEST = 'a'.repeat(64)

const presentProbe: AppleGateProbe = {
  directory: () => true,
  file: () => true,
  executable: () => true
}

function environment(overrides: Record<string, string | undefined> = {}) {
  return {
    workspaceRoot: '/workspace',
    corpusRoot: '/workspace/.local-audio-corpus/owner-regression-v1',
    manifestPath: '/workspace/docs/testing/manifest.json',
    aecBin: '/bin/audio-aec',
    appleSttBin: '/bin/stt-apple',
    translateBin: '/bin/translate-apple',
    ...overrides
  }
}

function coreExpectation(overrides: Record<string, unknown> = {}) {
  return {
    remoteAccepted: { min: 1 },
    meAccepted: { exact: 0 },
    meEchoDropped: { min: 0 },
    remoteTranslations: { min: 1 },
    meTranslations: { exact: 0 },
    maxSttFinalLatencyMs: 30_000,
    maxTranslationRequestLatencyMs: 15_000,
    maxAecProcessingLatencyMs: 30_000,
    maxDroppedFrames: 0,
    maxProcessLeaks: 0,
    maxTranslationFailures: 0,
    maxAecDroppedFrames: 0,
    legacySaturatedSamples: 0,
    digests: {
      remoteTranscriptSha256: [DIGEST],
      meTranscriptSha256: [DIGEST],
      remoteTranslationSha256: [DIGEST],
      meTranslationSha256: [DIGEST],
      aecInputSha256: [DIGEST],
      meSttInputSha256: [DIGEST]
    },
    ...overrides
  }
}

function baselineFixture(overrides: Record<string, unknown> = {}) {
  return {
    recordedAt: '2026-09-20',
    engine: 'apple-speechanalyzer-on-device',
    consent: 'OWNER explicit consent; counts and SHA-256 only',
    ownerEyeball: 'remote transcript sanity, me lane silence',
    scenarios: [{
      id: 'silent-near-end',
      languages: { remote: 'en', me: 'ja', remoteTranslationTarget: 'ja', meTranslationTarget: 'en' },
      expected: {
        core: coreExpectation(),
        recognizerDigestPolicy: 'gating',
        maxRemoteAccepted: 45,
        maxMeAccepted: 0,
        maxRemoteFinalizationLagMs: 5_000,
        maxMeFinalizationLagMs: 5_000,
        maxMeLeakWindows: 0
      }
    }],
    ...overrides
  }
}

function metricsFixture(overrides: Partial<AppleScenarioMetrics> = {}): AppleScenarioMetrics {
  return {
    scenarioId: 'silent-near-end',
    remoteLocale: 'en-US',
    meLocale: 'ja-JP',
    durationMs: 179_050,
    remoteFrames: 3_581,
    meFrames: 3_581,
    remoteAccepted: 12,
    meAccepted: 0,
    meEchoDropped: 2,
    remoteTranslations: 12,
    meTranslations: 0,
    maxSttFinalLatencyMs: 1_200,
    sttFinalLatencyP50Ms: 400,
    sttFinalLatencyP95Ms: 900,
    maxTranslationRequestLatencyMs: 800,
    remoteFinalizationLagMs: 0,
    meFinalizationLagMs: 0,
    meLeakWindows: 0,
    aecInputFrames: 3_581,
    aecOutputFrames: 3_581,
    aecDroppedFrames: 0,
    aecProcessingLatencyMs: 900,
    legacySaturatedSamples: 0,
    maxCadenceDriftMs: 4,
    clockSkewMs: 0.2,
    droppedFrames: 0,
    processLeaks: 0,
    translationFailures: 0,
    reframe20Exact: true,
    reframe50Exact: true,
    digests: {
      remoteTranscriptSha256: DIGEST,
      meTranscriptSha256: DIGEST,
      remoteTranslationSha256: DIGEST,
      meTranslationSha256: DIGEST,
      aecInputSha256: DIGEST,
      meSttInputSha256: DIGEST
    },
    ...overrides
  }
}

const expectation = () => parseAppleBaseline(baselineFixture()).scenarios[0].expected

describe('S63-6 Apple owner corpus gateの前提判定', () => {
  it.each([
    ['workspaceRoot', 'missing_workspace_root'],
    ['corpusRoot', 'missing_local_corpus'],
    ['manifestPath', 'missing_corpus_manifest'],
    ['aecBin', 'missing_aec_binary'],
    ['appleSttBin', 'missing_apple_stt_helper'],
    ['translateBin', 'missing_translation_helper']
  ])('%s不在は%sでREDにする', (key, code) => {
    expect(missingApplePrerequisite(environment({ [key]: undefined }), presentProbe)).toBe(code)
  })

  it('実体のないpathは存在判定で落とす(名前だけで前提を満たさない)', () => {
    const absent: AppleGateProbe = { directory: () => false, file: () => true, executable: () => true }
    expect(missingApplePrerequisite(environment(), absent)).toBe('missing_local_corpus')
    const notExecutable: AppleGateProbe = {
      directory: () => true, file: () => true, executable: () => false
    }
    expect(missingApplePrerequisite(environment(), notExecutable)).toBe('missing_aec_binary')
  })

  it('全前提が揃えばnullを返す', () => {
    expect(missingApplePrerequisite(environment(), presentProbe)).toBeNull()
  })
})

describe('S63-6 appleBaselineの閉shape解釈', () => {
  it('正規のbaselineを解釈し、言語と期待値を保持する', () => {
    const baseline = parseAppleBaseline(baselineFixture())
    expect(baseline.scenarios[0].languages.remote).toBe('en')
    expect(baseline.scenarios[0].expected.maxMeLeakWindows).toBe(0)
    expect(baseline.engine).toBe('apple-speechanalyzer-on-device')
  })

  it.each([
    ['未知field', { extra: 1 }, 'apple_baseline_fields'],
    ['engine差替え', { engine: 'whisper' }, 'apple_baseline_engine'],
    ['scenario空', { scenarios: [] }, 'apple_baseline_scenarios']
  ])('%sは拒否する', (_label, overrides, code) => {
    expect(() => parseAppleBaseline(baselineFixture(overrides))).toThrow(code)
  })

  it('Appleに安全な自動言語はないので`auto`を拒否する', () => {
    const invalid = baselineFixture()
    const scenarios = invalid.scenarios as Array<{ languages: Record<string, string> }>
    scenarios[0].languages.remote = 'auto'
    expect(() => parseAppleBaseline(invalid)).toThrow('apple_baseline_remote_language')
  })

  it('manifestのscenarioにbaselineが無ければREDのcodeを返す', () => {
    const baseline = parseAppleBaseline(baselineFixture())
    expect(matchBaselineScenarios(['silent-near-end'], baseline)).toBeNull()
    expect(matchBaselineScenarios(['silent-near-end', 'double-talk'], baseline))
      .toBe('apple_baseline_scenario_missing')
  })
})

describe('S63-6 scenario合否とgate確定', () => {
  it('全指標が期待内ならfailuresは0件', () => {
    expect(evaluateAppleScenario(metricsFixture(), expectation(), evaluateScenario)).toEqual([])
  })

  it.each([
    ['digest不一致', { digests: { ...metricsFixture().digests, remoteTranscriptSha256: 'b'.repeat(64) } },
      'digest_mismatch_remoteTranscriptSha256'],
    ['自分レーンの回り込み採用', { meAccepted: 1, meLeakWindows: 1 }, 'me_leak_windows'],
    ['finalの取りこぼし', { remoteFinalizationLagMs: 9_000 }, 'remote_finalization_lag'],
    ['final latency超過', { maxSttFinalLatencyMs: 60_000 }, 'stt_latency'],
    ['process残留', { processLeaks: 1 }, 'process_leaks'],
    ['AEC入出力の不一致', { aecOutputFrames: 3_580, aecDroppedFrames: 1 }, 'aec_frame_count']
  ])('%sはfailureになる', (_label, overrides, failure) => {
    const failures = evaluateAppleScenario(
      metricsFixture(overrides as Partial<AppleScenarioMetrics>),
      expectation(),
      evaluateScenario
    )
    expect(failures).toContain(failure)
  })

  it('試験装置の送出ずれ(clock skew・cadence drift)が大きくてもREDにしない', () => {
    // 2026-09-30、並行の全件テストの高負荷下で4回連続REDになった実測値を含む。
    for (const clockSkewMs of [7.3, 9.3, 11.3, 25.4, 29.5, 1_000]) {
      expect(evaluateAppleScenario(
        metricsFixture({ clockSkewMs, maxCadenceDriftMs: 600 }),
        expectation(),
        evaluateScenario
      )).toEqual([])
    }
  })

  it.each([
    ['取りこぼし', { droppedFrames: 1 }, 'dropped_frames'],
    ['自分レーンの漏れ', { meAccepted: 1, meLeakWindows: 1 }, 'me_leak_windows'],
    ['STT遅延', { maxSttFinalLatencyMs: 60_000 }, 'stt_latency'],
    ['翻訳失敗', { translationFailures: 1 }, 'translation_failures']
  ])('送出ずれが大きい回でも%sは引き続きREDにする', (_label, overrides, failure) => {
    const failures = evaluateAppleScenario(
      metricsFixture({ clockSkewMs: 29.5, maxCadenceDriftMs: 600, ...overrides } as Partial<AppleScenarioMetrics>),
      expectation(),
      evaluateScenario
    )
    expect(failures).toContain(failure)
    expect(failures).not.toContain('clock_skew')
    expect(failures).not.toContain('cadence_drift')
  })

  it('件数の上限超過はfailureになる(重複・ループ確定の検知)', () => {
    const failures = evaluateAppleScenario(
      metricsFixture({ remoteAccepted: 46, remoteTranslations: 46 }),
      expectation(),
      evaluateScenario
    )
    expect(failures).toContain('remote_accepted_over')
  })

  it('record-onlyは認識器digestの不一致を通すが、音声経路digestは通さない', () => {
    const recordOnly = baselineFixture()
    const scenarios = recordOnly.scenarios as Array<{ expected: Record<string, unknown> }>
    scenarios[0].expected.recognizerDigestPolicy = 'record-only'
    const expected = parseAppleBaseline(recordOnly).scenarios[0].expected
    const recognizerDrift = metricsFixture({
      digests: { ...metricsFixture().digests, remoteTranscriptSha256: 'c'.repeat(64) }
    })
    expect(evaluateAppleScenario(recognizerDrift, expected, evaluateScenario)).toEqual([])
    const audioDrift = metricsFixture({
      digests: { ...metricsFixture().digests, meSttInputSha256: 'c'.repeat(64) }
    })
    expect(evaluateAppleScenario(audioDrift, expected, evaluateScenario))
      .toContain('digest_mismatch_meSttInputSha256')
    // policyは閉じた2値。未知の値でbaselineを緩めない。
    scenarios[0].expected.recognizerDigestPolicy = 'ignore'
    expect(() => parseAppleBaseline(recordOnly)).toThrow('apple_baseline_digest_policy')
  })

  it('digest未設定のbaselineはREDにする(空欄をPASSへ昇格させない)', () => {
    const unset = baselineFixture()
    const scenarios = unset.scenarios as Array<{ expected: { core: Record<string, unknown> } }>
    scenarios[0].expected.core = coreExpectation({
      digests: {
        remoteTranscriptSha256: null, meTranscriptSha256: null, remoteTranslationSha256: null,
        meTranslationSha256: null, aecInputSha256: null, meSttInputSha256: null
      }
    })
    const failures = evaluateAppleScenario(
      metricsFixture(),
      parseAppleBaseline(unset).scenarios[0].expected,
      evaluateScenario
    )
    expect(failures).toContain('digest_unset_remoteTranscriptSha256')
  })

  it('全scenario PASSのときだけGREEN・exit 0', () => {
    expect(decideAppleGate({ reasonCode: null, scenarios: [{ status: 'PASS' }, { status: 'PASS' }] }))
      .toEqual({ status: 'GREEN', reasonCode: null, exitCode: 0 })
    expect(decideAppleGate({ reasonCode: null, scenarios: [{ status: 'PASS' }, { status: 'RED' }] }))
      .toEqual({ status: 'RED', reasonCode: 'scenario_failed', exitCode: 1 })
    expect(decideAppleGate({ reasonCode: null, scenarios: [] }))
      .toEqual({ status: 'RED', reasonCode: 'no_scenario_executed', exitCode: 1 })
    expect(decideAppleGate({ reasonCode: 'missing_local_corpus', scenarios: [{ status: 'PASS' }] }))
      .toEqual({ status: 'RED', reasonCode: 'missing_local_corpus', exitCode: 1 })
  })

  it('percentileは実測値の並びから取り、外挿しない', () => {
    expect(percentile([], 0.5)).toBe(0)
    expect(percentile([10, 20, 30, 40], 0.5)).toBe(20)
    expect(percentile([10, 20, 30, 40], 0.95)).toBe(40)
  })
})

describe('S63-6 release gateのlauncher', () => {
  it('環境変数が無ければ実helperを起動せず前提不足でREDを返す', () => {
    const completed = spawnSync(process.execPath, ['scripts/owner-local-corpus-gate.mjs'], {
      cwd: resolve('.'),
      env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '' },
      encoding: 'utf8',
      timeout: 60_000
    })
    expect(completed.status).toBe(1)
    expect(JSON.parse(completed.stdout.trim().split('\n').at(-1)!)).toMatchObject({
      schemaVersion: 2,
      status: 'RED',
      engine: 'apple-speechanalyzer-on-device',
      reasonCode: 'missing_workspace_root',
      scenarios: [],
      contentFieldsEmitted: 0,
      externalTransmissions: 0
    })
  })

  it('配布buildとartifact factoryの実経路だけが同じgateを通る', () => {
    const edition = readFileSync(resolve('scripts/build-edition.sh'), 'utf8')
    const factory = readFileSync(resolve('scripts/artifact-factory-lib.mjs'), 'utf8')
    expect(edition.indexOf('owner-local-corpus-gate.mjs'))
      .toBeLessThan(edition.indexOf('build-required-native-helpers.mjs'))
    expect(factory).toContain('if (invocation.fixtureMode)')
    expect(factory).toContain("run(process.execPath, [resolve('scripts/owner-local-corpus-gate.mjs')]")
  })

  it('旧Whisper runnerのPASSはrelease gateの経路に載らない', () => {
    const gate = readFileSync(resolve('scripts/owner-local-corpus-gate.mjs'), 'utf8')
    expect(gate).toContain('scripts/apple-corpus-replay.ts')
    expect(gate).not.toContain('scripts/local-corpus-replay.ts')
  })
})
