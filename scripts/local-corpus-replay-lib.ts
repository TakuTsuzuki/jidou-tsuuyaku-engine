import { createHash } from 'node:crypto'
import {
  createReadStream,
  lstatSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  type Stats
} from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { spawnSync } from 'node:child_process'
import { performance } from 'node:perf_hooks'
import type { SttSession } from '../src/main/pipeline/stt/SttProvider'
import type { WhisperPoolConfig } from '../experimental/whisper/serverPool'
import { WHISPER_MODEL_SHA256 } from '../experimental/whisper/WhisperModelManager'
import { CrossLanePcmEvidence, type PcmCorrelationConfig } from '@shared/crossLanePcm'
import {
  isCrossLaneTranscriptEcho,
  type AudioTimelineTranscript,
  type CrossLaneEchoConfig
} from '@shared/crossLaneEcho'
import { gateSttEvent, normalizeLang } from '@shared/langs'
import { LogArbiter, type ArbiterConfig } from '@shared/logArbiter'
import { applyGainInt16, PCM_FRAME_BYTES, STT_LANE_GAIN } from '@shared/pcm'
import type { Lang, ListenLang } from '@shared/types'
import { parseWavPcm16 } from '@shared/wav'

const SHA256 = /^[a-f0-9]{64}$/u
const SAFE_ID = /^[a-z0-9][a-z0-9.-]*$/u

export type ReplayProfile = 'synthetic' | 'local-probe' | 'owner-release'
export type ReplayStatus = 'PASS' | 'RED' | 'SKIP'
export type ReplayTrack = 'remote' | 'me'

export interface WhisperReplayEvidence {
  readonly modelSha256: string
  readonly decoder: {
    readonly threads: number
    readonly beamSize: 1
    readonly temperature: 0
    readonly temperatureFallback: true
    readonly noLanguageProbabilities: true
  }
}

/** 実ファイルを逐次hashする。モデル名・path・任意configを証跡へコピーしない。 */
export async function readWhisperReplayEvidence(
  modelPath: string,
  cfg: Pick<WhisperPoolConfig, 'threads'>
): Promise<WhisperReplayEvidence> {
  const hash = createHash('sha256')
  try {
    for await (const bytes of createReadStream(modelPath)) hash.update(bytes)
  } catch {
    throw new CorpusContractError('whisper_model_unreadable')
  }
  return {
    modelSha256: hash.digest('hex'),
    // serverPoolの起動引数・whisperClientのrequestと一致することを実呼出しのmockで検査する。
    decoder: { threads: cfg.threads, beamSize: 1, temperature: 0, temperatureFallback: true, noLanguageProbabilities: true }
  }
}

export function assertWhisperReplayModel(profile: ReplayProfile, modelSha256: string): void {
  if (profile === 'owner-release' && modelSha256 !== WHISPER_MODEL_SHA256) {
    throw new CorpusContractError('whisper_model_mismatch')
  }
}

export type CaptureStage = 'system-tap-16k-v1' | 'post-stt-gain-v1' | 'pre-aec-raw16k'
export type ClippingIrreversibility =
  | 'none-introduced-by-capture-stage'
  | 'possible-and-unrecoverable-after-int16-saturation'

export interface CountExpectation {
  readonly exact?: number
  readonly min?: number
}

export interface CorpusFileEntry {
  readonly id: string
  readonly file: string
  readonly track: ReplayTrack
  readonly sha256: string
  readonly sampleRate: number
  readonly channels: number
  readonly durationMs: number
  readonly captureStage: CaptureStage
  readonly appliedGain: number
  readonly clippingIrreversibility: ClippingIrreversibility
}

export interface ScenarioDigestExpectations {
  readonly remoteTranscriptSha256: readonly string[] | null
  readonly meTranscriptSha256: readonly string[] | null
  readonly remoteTranslationSha256: readonly string[] | null
  readonly meTranslationSha256: readonly string[] | null
  readonly aecInputSha256: readonly string[] | null
  readonly meSttInputSha256: readonly string[] | null
}

export interface CorpusScenarioExpectation {
  readonly remoteAccepted: CountExpectation
  readonly meAccepted: CountExpectation
  readonly meEchoDropped: CountExpectation
  readonly remoteTranslations: CountExpectation
  readonly meTranslations: CountExpectation
  readonly maxSttFinalLatencyMs: number
  readonly maxTranslationRequestLatencyMs: number
  readonly maxAecProcessingLatencyMs: number
  readonly maxCadenceDriftMs: number
  readonly maxClockSkewMs: number
  readonly maxDroppedFrames: number
  readonly maxProcessLeaks: number
  readonly maxTranslationFailures: number
  readonly maxAecDroppedFrames: number
  readonly legacySaturatedSamples: number
  readonly digests: ScenarioDigestExpectations
}

export interface CorpusScenario {
  readonly id: string
  readonly remoteFileId: string
  readonly meFileId: string
  readonly languages: {
    readonly remote: ListenLang
    readonly me: Lang
    readonly remoteTranslationTarget: Lang
    readonly meTranslationTarget: Lang
  }
  readonly frameCadenceMs: {
    readonly remote: 20 | 50
    readonly me: 20 | 50
    readonly reframeChecks: readonly [20, 50]
  }
  readonly expected: CorpusScenarioExpectation
}

export interface LocalCorpusManifest {
  readonly schemaVersion: 1
  readonly corpusId: string
  readonly authority: {
    readonly profile: 'owner-explicit-consent-local-development'
    readonly retention: 'owner-explicit-delete-only'
    readonly externalTransmission: 'forbidden'
    readonly gitTracking: 'forbidden'
  }
  readonly format: {
    readonly sampleRate: 16000
    readonly channels: 1
  }
  readonly pipeline: {
    readonly aecProtocol: 'jido.audio-aec.protocol.v1'
    readonly sttLaneGain: 6
    readonly meVadAbsMinRms: number
  }
  readonly files: readonly CorpusFileEntry[]
  readonly scenarios: readonly CorpusScenario[]
  /** Apple経路の期待値(S63-6)。未解釈のまま渡し、Apple runnerのparserが閉shapeで読む。 */
  readonly appleBaseline?: unknown
}

export interface ReplayFinal {
  readonly track: ReplayTrack
  readonly id: string
  readonly text: string
  readonly lang?: string
  readonly startMs: number
  readonly endMs: number
  readonly observedAtMs: number
}

export interface AcceptedFinal extends ReplayFinal {
  readonly normalizedLang?: Lang
}

export interface ScenarioMetrics {
  readonly scenarioId: string
  readonly durationMs: number
  readonly remoteFrames: number
  readonly meFrames: number
  readonly remoteAccepted: number
  readonly meAccepted: number
  readonly meEchoDropped: number
  readonly remoteTranslations: number
  readonly meTranslations: number
  readonly maxSttFinalLatencyMs: number
  readonly maxTranslationRequestLatencyMs: number
  readonly maxCadenceDriftMs: number
  readonly clockSkewMs: number
  readonly droppedFrames: number
  readonly processLeaks: number
  readonly translationFailures: number
  readonly aecInputFrames: number
  readonly aecOutputFrames: number
  readonly aecDroppedFrames: number
  readonly aecProcessingLatencyMs: number
  readonly legacySaturatedSamples: number
  readonly meVadAbsMinRms: number
  readonly reframe20Exact: boolean
  readonly reframe50Exact: boolean
  readonly digests: {
    readonly remoteTranscriptSha256: string
    readonly meTranscriptSha256: string
    readonly remoteTranslationSha256: string
    readonly meTranslationSha256: string
    readonly aecInputSha256: string
    readonly meSttInputSha256: string
  }
}

export interface ScenarioClassification {
  readonly remoteAccepted: readonly AcceptedFinal[]
  readonly meAccepted: readonly AcceptedFinal[]
  readonly meEchoDropped: number
  readonly gatedDrops: number
}

export interface CorpusAudio {
  readonly entry: CorpusFileEntry
  readonly pcm: Buffer
}

export interface AecReplayResult {
  readonly preAecMic: Buffer
  readonly meSttPcm: Buffer
  readonly inputFrames: number
  readonly outputFrames: number
  readonly droppedFrames: number
  readonly processingLatencyMs: number
  readonly legacySaturatedSamples: number
  readonly aecInputSha256: string
  readonly meSttInputSha256: string
}

export class CorpusContractError extends Error {
  constructor(readonly code: string) {
    super(code)
    this.name = 'CorpusContractError'
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function record(value: unknown, code: string): Record<string, unknown> {
  if (!isRecord(value)) throw new CorpusContractError(code)
  return value
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[], code: string): void {
  const actual = Object.keys(value).sort()
  const expected = [...keys].sort()
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw new CorpusContractError(code)
  }
}

function text(value: unknown, code: string): string {
  if (typeof value !== 'string' || value.length === 0) throw new CorpusContractError(code)
  return value
}

function integer(value: unknown, code: string, minimum = 0): number {
  if (!Number.isInteger(value) || (value as number) < minimum) throw new CorpusContractError(code)
  return value as number
}

function finite(value: unknown, code: string, minimum = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum) {
    throw new CorpusContractError(code)
  }
  return value
}

function parseCount(value: unknown, code: string): CountExpectation {
  const source = record(value, code)
  const keys = Object.keys(source)
  if (keys.length !== 1 || (keys[0] !== 'exact' && keys[0] !== 'min')) {
    throw new CorpusContractError(code)
  }
  const count = integer(source[keys[0]], code, 0)
  return keys[0] === 'exact' ? { exact: count } : { min: count }
}

function parseDigest(value: unknown, code: string): readonly string[] | null {
  if (value === null) return null
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > 4 ||
    value.some((candidate) => typeof candidate !== 'string' || !SHA256.test(candidate)) ||
    new Set(value).size !== value.length
  ) throw new CorpusContractError(code)
  return [...value]
}

function parseFile(value: unknown): CorpusFileEntry {
  const source = record(value, 'manifest_file_not_object')
  exactKeys(source, [
    'id', 'file', 'track', 'sha256', 'sampleRate', 'channels', 'durationMs',
    'captureStage', 'appliedGain', 'clippingIrreversibility'
  ], 'manifest_file_fields')
  const id = text(source.id, 'manifest_file_id')
  const file = text(source.file, 'manifest_file_name')
  const track = source.track
  if (!SAFE_ID.test(id)) throw new CorpusContractError('manifest_file_id')
  if (isAbsolute(file) || basename(file) !== file || !file.endsWith('.wav')) {
    throw new CorpusContractError('manifest_file_name')
  }
  if (track !== 'remote' && track !== 'me') throw new CorpusContractError('manifest_file_track')
  const captureStage = source.captureStage
  const clippingIrreversibility = source.clippingIrreversibility
  if (
    captureStage !== 'system-tap-16k-v1' &&
    captureStage !== 'post-stt-gain-v1' &&
    captureStage !== 'pre-aec-raw16k'
  ) throw new CorpusContractError('manifest_file_capture_stage')
  if (
    clippingIrreversibility !== 'none-introduced-by-capture-stage' &&
    clippingIrreversibility !== 'possible-and-unrecoverable-after-int16-saturation'
  ) throw new CorpusContractError('manifest_file_clipping_irreversibility')
  const appliedGain = finite(source.appliedGain, 'manifest_file_applied_gain', 1)
  if (
    (track === 'remote' && (
      captureStage !== 'system-tap-16k-v1' ||
      appliedGain !== 1 ||
      clippingIrreversibility !== 'none-introduced-by-capture-stage'
    )) ||
    (track === 'me' && captureStage === 'post-stt-gain-v1' && (
      appliedGain !== STT_LANE_GAIN ||
      clippingIrreversibility !== 'possible-and-unrecoverable-after-int16-saturation'
    )) ||
    (track === 'me' && captureStage === 'pre-aec-raw16k' && (
      appliedGain !== 1 ||
      clippingIrreversibility !== 'none-introduced-by-capture-stage'
    )) ||
    (track === 'me' && captureStage === 'system-tap-16k-v1')
  ) throw new CorpusContractError('manifest_file_capture_lineage')
  const sha = text(source.sha256, 'manifest_file_sha256')
  if (!SHA256.test(sha)) throw new CorpusContractError('manifest_file_sha256')
  return {
    id,
    file,
    track,
    sha256: sha,
    sampleRate: integer(source.sampleRate, 'manifest_file_sample_rate', 1),
    channels: integer(source.channels, 'manifest_file_channels', 1),
    durationMs: finite(source.durationMs, 'manifest_file_duration', 1),
    captureStage,
    appliedGain,
    clippingIrreversibility
  }
}

function parseScenario(value: unknown): CorpusScenario {
  const source = record(value, 'manifest_scenario_not_object')
  exactKeys(source, [
    'id', 'remoteFileId', 'meFileId', 'languages', 'frameCadenceMs', 'expected'
  ], 'manifest_scenario_fields')
  const id = text(source.id, 'manifest_scenario_id')
  if (!SAFE_ID.test(id)) throw new CorpusContractError('manifest_scenario_id')

  const languages = record(source.languages, 'manifest_scenario_languages')
  exactKeys(languages, [
    'remote', 'me', 'remoteTranslationTarget', 'meTranslationTarget'
  ], 'manifest_scenario_language_fields')
  const languageSet = new Set<Lang>([
    'en', 'ja', 'zh', 'ko', 'es', 'fr', 'de', 'pt', 'hi', 'id', 'vi', 'ar'
  ])
  const remote = text(languages.remote, 'manifest_scenario_remote_language')
  const me = text(languages.me, 'manifest_scenario_me_language')
  const remoteTranslationTarget = text(
    languages.remoteTranslationTarget,
    'manifest_scenario_remote_translation_target'
  )
  const meTranslationTarget = text(
    languages.meTranslationTarget,
    'manifest_scenario_me_translation_target'
  )
  if (remote !== 'auto' && !languageSet.has(remote as Lang)) {
    throw new CorpusContractError('manifest_scenario_remote_language')
  }
  for (const [candidate, code] of [
    [me, 'manifest_scenario_me_language'],
    [remoteTranslationTarget, 'manifest_scenario_remote_translation_target'],
    [meTranslationTarget, 'manifest_scenario_me_translation_target']
  ] as const) {
    if (!languageSet.has(candidate as Lang)) throw new CorpusContractError(code)
  }

  const cadence = record(source.frameCadenceMs, 'manifest_scenario_cadence')
  exactKeys(cadence, ['remote', 'me', 'reframeChecks'], 'manifest_scenario_cadence_fields')
  if (cadence.remote !== 20 && cadence.remote !== 50) {
    throw new CorpusContractError('manifest_scenario_remote_cadence')
  }
  if (cadence.me !== 20 && cadence.me !== 50) {
    throw new CorpusContractError('manifest_scenario_me_cadence')
  }
  if (
    !Array.isArray(cadence.reframeChecks) ||
    cadence.reframeChecks.length !== 2 ||
    cadence.reframeChecks[0] !== 20 ||
    cadence.reframeChecks[1] !== 50
  ) {
    throw new CorpusContractError('manifest_scenario_reframe_checks')
  }

  return {
    id,
    remoteFileId: text(source.remoteFileId, 'manifest_scenario_remote_file'),
    meFileId: text(source.meFileId, 'manifest_scenario_me_file'),
    languages: {
      remote: remote as ListenLang,
      me: me as Lang,
      remoteTranslationTarget: remoteTranslationTarget as Lang,
      meTranslationTarget: meTranslationTarget as Lang
    },
    frameCadenceMs: {
      remote: cadence.remote,
      me: cadence.me,
      reframeChecks: [20, 50]
    },
    expected: parseScenarioExpectation(source.expected)
  }
}

/** engine別runnerが同じ受理条件を共有するための単独parser(Apple baselineも使う)。 */
export function parseScenarioExpectation(value: unknown): CorpusScenarioExpectation {
  const expected = record(value, 'manifest_scenario_expected')
  exactKeys(expected, [
    'remoteAccepted', 'meAccepted', 'meEchoDropped', 'remoteTranslations',
    'meTranslations', 'maxSttFinalLatencyMs', 'maxTranslationRequestLatencyMs',
    'maxAecProcessingLatencyMs', 'maxCadenceDriftMs', 'maxClockSkewMs',
    'maxDroppedFrames', 'maxProcessLeaks', 'maxTranslationFailures',
    'maxAecDroppedFrames', 'legacySaturatedSamples', 'digests'
  ], 'manifest_scenario_expected_fields')
  const digests = record(expected.digests, 'manifest_scenario_digests')
  exactKeys(digests, [
    'remoteTranscriptSha256', 'meTranscriptSha256', 'remoteTranslationSha256',
    'meTranslationSha256', 'aecInputSha256', 'meSttInputSha256'
  ], 'manifest_scenario_digest_fields')

  return {
    remoteAccepted: parseCount(expected.remoteAccepted, 'manifest_expected_remote_accepted'),
    meAccepted: parseCount(expected.meAccepted, 'manifest_expected_me_accepted'),
    meEchoDropped: parseCount(expected.meEchoDropped, 'manifest_expected_me_echo_dropped'),
    remoteTranslations: parseCount(
      expected.remoteTranslations,
      'manifest_expected_remote_translations'
    ),
    meTranslations: parseCount(expected.meTranslations, 'manifest_expected_me_translations'),
    maxSttFinalLatencyMs: finite(
      expected.maxSttFinalLatencyMs,
      'manifest_expected_stt_latency',
      1
    ),
    maxTranslationRequestLatencyMs: finite(
      expected.maxTranslationRequestLatencyMs,
      'manifest_expected_translation_latency',
      1
    ),
    maxAecProcessingLatencyMs: finite(
      expected.maxAecProcessingLatencyMs,
      'manifest_expected_aec_latency',
      1
    ),
    maxCadenceDriftMs: finite(
      expected.maxCadenceDriftMs,
      'manifest_expected_cadence_drift'
    ),
    maxClockSkewMs: finite(expected.maxClockSkewMs, 'manifest_expected_clock_skew'),
    maxDroppedFrames: integer(expected.maxDroppedFrames, 'manifest_expected_dropped_frames'),
    maxProcessLeaks: integer(expected.maxProcessLeaks, 'manifest_expected_process_leaks'),
    maxTranslationFailures: integer(
      expected.maxTranslationFailures,
      'manifest_expected_translation_failures'
    ),
    maxAecDroppedFrames: integer(
      expected.maxAecDroppedFrames,
      'manifest_expected_aec_dropped_frames'
    ),
    legacySaturatedSamples: integer(
      expected.legacySaturatedSamples,
      'manifest_expected_legacy_saturated_samples'
    ),
    digests: {
      remoteTranscriptSha256: parseDigest(
        digests.remoteTranscriptSha256,
        'manifest_expected_remote_transcript_digest'
      ),
      meTranscriptSha256: parseDigest(
        digests.meTranscriptSha256,
        'manifest_expected_me_transcript_digest'
      ),
      remoteTranslationSha256: parseDigest(
        digests.remoteTranslationSha256,
        'manifest_expected_remote_translation_digest'
      ),
      meTranslationSha256: parseDigest(
        digests.meTranslationSha256,
        'manifest_expected_me_translation_digest'
      ),
      aecInputSha256: parseDigest(
        digests.aecInputSha256,
        'manifest_expected_aec_input_digest'
      ),
      meSttInputSha256: parseDigest(
        digests.meSttInputSha256,
        'manifest_expected_me_stt_input_digest'
      )
    }
  }
}

export function parseLocalCorpusManifest(value: unknown): LocalCorpusManifest {
  const source = record(value, 'manifest_not_object')
  // `appleBaseline`だけは任意。中身の閉shape検査はApple runner側のparserが行う
  // (whisper runnerはこのsectionを読まず、他の追加fieldは従来どおり拒否する)。
  exactKeys(source, [
    'schemaVersion', 'corpusId', 'authority', 'format', 'pipeline', 'files', 'scenarios',
    ...('appleBaseline' in source ? ['appleBaseline'] : [])
  ], 'manifest_fields')
  if (source.schemaVersion !== 1) throw new CorpusContractError('manifest_schema_version')
  const corpusId = text(source.corpusId, 'manifest_corpus_id')
  if (!SAFE_ID.test(corpusId)) throw new CorpusContractError('manifest_corpus_id')

  const authority = record(source.authority, 'manifest_authority')
  exactKeys(authority, [
    'profile', 'retention', 'externalTransmission', 'gitTracking'
  ], 'manifest_authority_fields')
  if (
    authority.profile !== 'owner-explicit-consent-local-development' ||
    authority.retention !== 'owner-explicit-delete-only' ||
    authority.externalTransmission !== 'forbidden' ||
    authority.gitTracking !== 'forbidden'
  ) {
    throw new CorpusContractError('manifest_authority_values')
  }

  const format = record(source.format, 'manifest_format')
  exactKeys(format, ['sampleRate', 'channels'], 'manifest_format_fields')
  if (format.sampleRate !== 16_000 || format.channels !== 1) {
    throw new CorpusContractError('manifest_format_values')
  }
  const pipeline = record(source.pipeline, 'manifest_pipeline')
  exactKeys(
    pipeline,
    ['aecProtocol', 'sttLaneGain', 'meVadAbsMinRms'],
    'manifest_pipeline_fields'
  )
  if (pipeline.aecProtocol !== AEC_PROTOCOL || pipeline.sttLaneGain !== STT_LANE_GAIN) {
    throw new CorpusContractError('manifest_pipeline_values')
  }
  const meVadAbsMinRms = finite(
    pipeline.meVadAbsMinRms,
    'manifest_pipeline_me_vad_abs_min_rms',
    1
  )
  if (!Array.isArray(source.files) || source.files.length === 0) {
    throw new CorpusContractError('manifest_files')
  }
  if (!Array.isArray(source.scenarios) || source.scenarios.length === 0) {
    throw new CorpusContractError('manifest_scenarios')
  }
  const files = source.files.map(parseFile)
  const scenarios = source.scenarios.map(parseScenario)
  const fileIds = new Set(files.map((entry) => entry.id))
  if (fileIds.size !== files.length) throw new CorpusContractError('manifest_duplicate_file_id')
  const fileNames = new Set(files.map((entry) => entry.file))
  if (fileNames.size !== files.length) throw new CorpusContractError('manifest_duplicate_file_name')
  const scenarioIds = new Set(scenarios.map((entry) => entry.id))
  if (scenarioIds.size !== scenarios.length) {
    throw new CorpusContractError('manifest_duplicate_scenario_id')
  }
  for (const scenario of scenarios) {
    const remote = files.find((entry) => entry.id === scenario.remoteFileId)
    const me = files.find((entry) => entry.id === scenario.meFileId)
    if (!remote || remote.track !== 'remote') {
      throw new CorpusContractError('manifest_scenario_remote_reference')
    }
    if (!me || me.track !== 'me') throw new CorpusContractError('manifest_scenario_me_reference')
  }
  return {
    schemaVersion: 1,
    corpusId,
    authority: {
      profile: 'owner-explicit-consent-local-development',
      retention: 'owner-explicit-delete-only',
      externalTransmission: 'forbidden',
      gitTracking: 'forbidden'
    },
    format: { sampleRate: 16_000, channels: 1 },
    pipeline: {
      aecProtocol: AEC_PROTOCOL,
      sttLaneGain: STT_LANE_GAIN,
      meVadAbsMinRms
    },
    files,
    scenarios,
    ...('appleBaseline' in source ? { appleBaseline: source.appleBaseline } : {})
  }
}

export function sha256(bytes: Uint8Array | string): string {
  return createHash('sha256').update(bytes).digest('hex')
}

export function sha256File(path: string): string {
  return sha256(readFileSync(path))
}

const AEC_HEADER_BYTES = 16
const AEC_OUTPUT_PACKET_BYTES = AEC_HEADER_BYTES + PCM_FRAME_BYTES
const AEC_INPUT_MAGIC = Buffer.from('JAE1')
const AEC_OUTPUT_MAGIC = Buffer.from('JAO1')
const AEC_PROTOCOL = 'jido.audio-aec.protocol.v1'

function saturatedSampleCount(pcm: Buffer): number {
  let count = 0
  for (let offset = 0; offset < pcm.byteLength; offset += 2) {
    const sample = pcm.readInt16LE(offset)
    if (sample === 32767 || sample === -32768) count++
  }
  return count
}

/**
 * Legacy Personal captureはSTT_LANE_GAIN後のbytes。AECの生mic入力へ戻す際は
 * int16範囲内でのみ1/gainし、既に飽和した波形は復元不能として計数する。
 */
export function restorePreAecMic(capturedPcm: Buffer, entry: CorpusFileEntry): {
  readonly pcm: Buffer
  readonly legacySaturatedSamples: number
} {
  if (entry.track !== 'me') throw new CorpusContractError('aec_input_track')
  if (capturedPcm.byteLength % 2 !== 0) throw new CorpusContractError('aec_input_pcm')
  if (entry.captureStage === 'pre-aec-raw16k') {
    return { pcm: Buffer.from(capturedPcm), legacySaturatedSamples: 0 }
  }
  if (entry.captureStage !== 'post-stt-gain-v1' || entry.appliedGain !== STT_LANE_GAIN) {
    throw new CorpusContractError('aec_input_lineage')
  }
  const restored = Buffer.allocUnsafe(capturedPcm.byteLength)
  for (let offset = 0; offset < capturedPcm.byteLength; offset += 2) {
    restored.writeInt16LE(Math.round(capturedPcm.readInt16LE(offset) / entry.appliedGain), offset)
  }
  return {
    pcm: restored,
    legacySaturatedSamples: saturatedSampleCount(capturedPcm)
  }
}

/** Actual product AEC protocol: raw remote + restored raw mic -> AEC -> STT_LANE_GAIN. */
export function runAecReplay(input: {
  readonly aecBin: string
  readonly remotePcm: Buffer
  readonly capturedMicPcm: Buffer
  readonly micEntry: CorpusFileEntry
  readonly timeoutMs: number
}): AecReplayResult {
  if (
    input.remotePcm.byteLength !== input.capturedMicPcm.byteLength ||
    input.remotePcm.byteLength === 0 ||
    input.remotePcm.byteLength % PCM_FRAME_BYTES !== 0
  ) throw new CorpusContractError('aec_pair_frame_alignment')
  const restored = restorePreAecMic(input.capturedMicPcm, input.micEntry)
  const inputFrames = input.remotePcm.byteLength / PCM_FRAME_BYTES
  const packets: Buffer[] = []
  for (let index = 0; index < inputFrames; index++) {
    const header = Buffer.alloc(AEC_HEADER_BYTES)
    AEC_INPUT_MAGIC.copy(header)
    header.writeUInt32LE(1, 4)
    header.writeBigUInt64LE(BigInt(index), 8)
    const start = index * PCM_FRAME_BYTES
    const end = start + PCM_FRAME_BYTES
    packets.push(
      header,
      input.remotePcm.subarray(start, end),
      restored.pcm.subarray(start, end)
    )
  }
  const aecInputSha256 = sha256(Buffer.concat([input.remotePcm, restored.pcm]))
  const startedAt = performance.now()
  const completed = spawnSync(input.aecBin, [], {
    input: Buffer.concat(packets),
    maxBuffer: Math.max(64 * 1024 * 1024, inputFrames * AEC_OUTPUT_PACKET_BYTES + 1024),
    timeout: input.timeoutMs,
    encoding: 'buffer'
  })
  const processingLatencyMs = performance.now() - startedAt
  if (completed.error) {
    const code = 'code' in completed.error && completed.error.code === 'ETIMEDOUT'
      ? 'aec_processing_timeout'
      : 'aec_process_error'
    throw new CorpusContractError(code)
  }
  if (completed.status !== 0) throw new CorpusContractError('aec_process_exit')
  const stdout = Buffer.from(completed.stdout)
  const stderr = Buffer.from(completed.stderr).toString('utf8')
  const ready = stderr.split('\n').some((line) => {
    try {
      const value: unknown = JSON.parse(line)
      return isRecord(value) && value.ok === true && value.protocol === AEC_PROTOCOL
    } catch {
      return false
    }
  })
  if (!ready) throw new CorpusContractError('aec_protocol_not_ready')
  if (stdout.byteLength !== inputFrames * AEC_OUTPUT_PACKET_BYTES) {
    throw new CorpusContractError('aec_output_frame_count')
  }
  const processedFrames: Buffer[] = []
  for (let index = 0; index < inputFrames; index++) {
    const start = index * AEC_OUTPUT_PACKET_BYTES
    const packet = stdout.subarray(start, start + AEC_OUTPUT_PACKET_BYTES)
    if (
      !packet.subarray(0, 4).equals(AEC_OUTPUT_MAGIC) ||
      packet.readUInt32LE(4) !== 1 ||
      packet.readBigUInt64LE(8) !== BigInt(index)
    ) throw new CorpusContractError('aec_output_identity')
    processedFrames.push(Buffer.from(packet.subarray(AEC_HEADER_BYTES)))
  }
  const processed = Buffer.concat(processedFrames)
  const processedSamples = new Int16Array(
    processed.buffer,
    processed.byteOffset,
    processed.byteLength / 2
  )
  const meSttPcm = Buffer.from(applyGainInt16(processedSamples, STT_LANE_GAIN).buffer)
  return {
    preAecMic: restored.pcm,
    meSttPcm,
    inputFrames,
    outputFrames: processedFrames.length,
    droppedFrames: inputFrames - processedFrames.length,
    processingLatencyMs,
    legacySaturatedSamples: restored.legacySaturatedSamples,
    aecInputSha256,
    meSttInputSha256: sha256(meSttPcm)
  }
}

function requireMode(stat: Stats, expected: number, code: string): void {
  if ((stat.mode & 0o777) !== expected) throw new CorpusContractError(code)
  if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) {
    throw new CorpusContractError(`${code}_owner`)
  }
}

function requireInside(parent: string, child: string, code: string): void {
  const rel = relative(parent, child)
  if (rel === '' || rel.startsWith(`..${sep}`) || rel === '..' || isAbsolute(rel)) {
    throw new CorpusContractError(code)
  }
}

function requireGitIgnoredAndUntracked(workspaceRoot: string, corpusRoot: string): void {
  const relativeCorpus = relative(workspaceRoot, corpusRoot)
  const ignored = spawnSync('git', ['-C', workspaceRoot, 'check-ignore', '-q', '--', relativeCorpus], {
    stdio: 'ignore'
  })
  if (ignored.status !== 0) throw new CorpusContractError('corpus_not_git_ignored')
  const tracked = spawnSync('git', ['-C', workspaceRoot, 'ls-files', '--', relativeCorpus], {
    encoding: 'utf8'
  })
  if (tracked.status !== 0 || tracked.stdout.trim().length > 0) {
    throw new CorpusContractError('corpus_git_tracked')
  }
}

function requireManifestTracked(workspaceRoot: string, manifestPath: string): void {
  const relativeManifest = relative(workspaceRoot, manifestPath)
  const tracked = spawnSync(
    'git',
    ['-C', workspaceRoot, 'ls-files', '--error-unmatch', '--', relativeManifest],
    { stdio: 'ignore' }
  )
  if (tracked.status !== 0) throw new CorpusContractError('manifest_not_git_tracked')
}

export function loadAndValidateCorpus(
  workspaceRootInput: string,
  corpusRootInput: string,
  manifestPathInput: string
): { manifest: LocalCorpusManifest; manifestSha256: string; audio: ReadonlyMap<string, CorpusAudio> } {
  const workspaceRoot = realpathSync(workspaceRootInput)
  const corpusRoot = realpathSync(corpusRootInput)
  const manifestPath = realpathSync(manifestPathInput)
  requireInside(workspaceRoot, corpusRoot, 'corpus_outside_workspace')
  requireInside(workspaceRoot, manifestPath, 'manifest_outside_workspace')
  const corpusParts = relative(workspaceRoot, corpusRoot).split(sep)
  if (corpusParts.length !== 2 || corpusParts[0] !== '.local-audio-corpus') {
    throw new CorpusContractError('corpus_location')
  }
  const corpusParent = dirname(corpusRoot)
  const parentStat = lstatSync(corpusParent)
  if (!parentStat.isDirectory() || parentStat.isSymbolicLink()) {
    throw new CorpusContractError('corpus_parent_type')
  }
  requireMode(parentStat, 0o700, 'corpus_parent_mode')
  const corpusStat = lstatSync(corpusRoot)
  if (!corpusStat.isDirectory() || corpusStat.isSymbolicLink()) {
    throw new CorpusContractError('corpus_root_type')
  }
  requireMode(corpusStat, 0o700, 'corpus_root_mode')
  requireGitIgnoredAndUntracked(workspaceRoot, corpusRoot)
  requireManifestTracked(workspaceRoot, manifestPath)

  const manifestBytes = readFileSync(manifestPath)
  let manifestJson: unknown
  try {
    manifestJson = JSON.parse(manifestBytes.toString('utf8'))
  } catch {
    throw new CorpusContractError('manifest_json')
  }
  const manifest = parseLocalCorpusManifest(manifestJson)
  if (manifest.corpusId !== basename(corpusRoot)) {
    throw new CorpusContractError('corpus_id_path_mismatch')
  }
  const actualNames = readdirSync(corpusRoot).sort()
  const expectedNames = manifest.files.map((entry) => entry.file).sort()
  if (
    actualNames.length !== expectedNames.length ||
    actualNames.some((name, index) => name !== expectedNames[index])
  ) {
    throw new CorpusContractError('corpus_file_set')
  }
  const audio = new Map<string, CorpusAudio>()
  for (const entry of manifest.files) {
    const path = join(corpusRoot, entry.file)
    const fileStat = lstatSync(path)
    if (!fileStat.isFile() || fileStat.isSymbolicLink()) {
      throw new CorpusContractError('corpus_file_type')
    }
    requireMode(fileStat, 0o600, 'corpus_file_mode')
    const bytes = readFileSync(path)
    if (sha256(bytes) !== entry.sha256) throw new CorpusContractError('corpus_file_sha256')
    const wav = parseWavPcm16(bytes)
    if (!wav) throw new CorpusContractError('corpus_file_wav_format')
    if (
      wav.sampleRate !== entry.sampleRate ||
      wav.channels !== entry.channels
    ) {
      throw new CorpusContractError('corpus_file_audio_metadata')
    }
    const durationMs = (wav.data.byteLength / 2 / wav.channels / wav.sampleRate) * 1_000
    if (Math.abs(durationMs - entry.durationMs) > 0.001) {
      throw new CorpusContractError('corpus_file_duration')
    }
    audio.set(entry.id, { entry, pcm: Buffer.from(wav.data) })
  }
  return { manifest, manifestSha256: sha256(manifestBytes), audio }
}

export function framePcmExact(
  pcm: Buffer,
  sampleRate: number,
  cadenceMs: 20 | 50
): readonly Buffer[] {
  const frameBytes = (sampleRate * cadenceMs * 2) / 1_000
  if (!Number.isInteger(frameBytes) || frameBytes <= 0 || pcm.byteLength % 2 !== 0) {
    throw new CorpusContractError('pcm_frame_format')
  }
  const frames: Buffer[] = []
  for (let offset = 0; offset < pcm.byteLength; offset += frameBytes) {
    // Capture停止時の末尾はcadence未満になり得る。捨てたりzero paddingしたりせず、
    // 短い最終frameとして送り、再結合hashでbyte-exactを証明する。
    frames.push(pcm.subarray(offset, Math.min(offset + frameBytes, pcm.byteLength)))
  }
  return frames
}

export async function playPair(
  scenario: CorpusScenario,
  remoteSession: SttSession,
  meSession: SttSession,
  remotePcm: Buffer,
  mePcm: Buffer
): Promise<{
  remoteFrames: number
  meFrames: number
  maxCadenceDriftMs: number
  maxClockSkewMs: number
  durationMs: number
  droppedFrames: number
}> {
  const delay = (ms: number): Promise<void> =>
    new Promise((resolveDelay) => setTimeout(resolveDelay, Math.max(0, ms)))
  const remoteFrames = framePcmExact(remotePcm, 16_000, scenario.frameCadenceMs.remote)
  const meFrames = framePcmExact(mePcm, 16_000, scenario.frameCadenceMs.me)
  const remoteDurationMs = remotePcm.byteLength / 2 / 16_000 * 1_000
  const meDurationMs = mePcm.byteLength / 2 / 16_000 * 1_000
  const durationMs = Math.max(remoteDurationMs, meDurationMs)
  let remoteIndex = 0
  let meIndex = 0
  let nextRemoteMs = 0
  let nextMeMs = 0
  let previousRemoteAt: number | null = null
  let previousMeAt: number | null = null
  let maxCadenceDriftMs = 0
  let maxClockSkewMs = 0
  const startedAt = performance.now()

  while (remoteIndex < remoteFrames.length || meIndex < meFrames.length) {
    const nextAt = Math.min(
      remoteIndex < remoteFrames.length ? nextRemoteMs : Number.POSITIVE_INFINITY,
      meIndex < meFrames.length ? nextMeMs : Number.POSITIVE_INFINITY
    )
    await delay(startedAt + nextAt - performance.now())
    let remoteSentAt: number | null = null
    let meSentAt: number | null = null
    if (remoteIndex < remoteFrames.length && nextRemoteMs === nextAt) {
      const actualAt = performance.now() - startedAt
      if (previousRemoteAt !== null) {
        maxCadenceDriftMs = Math.max(
          maxCadenceDriftMs,
          Math.abs(actualAt - previousRemoteAt - scenario.frameCadenceMs.remote)
        )
      }
      remoteSession.sendAudio(remoteFrames[remoteIndex++])
      remoteSentAt = actualAt
      previousRemoteAt = actualAt
      nextRemoteMs += scenario.frameCadenceMs.remote
    }
    if (meIndex < meFrames.length && nextMeMs === nextAt) {
      const actualAt = performance.now() - startedAt
      if (previousMeAt !== null) {
        maxCadenceDriftMs = Math.max(
          maxCadenceDriftMs,
          Math.abs(actualAt - previousMeAt - scenario.frameCadenceMs.me)
        )
      }
      meSession.sendAudio(meFrames[meIndex++])
      meSentAt = actualAt
      previousMeAt = actualAt
      nextMeMs += scenario.frameCadenceMs.me
    }
    if (remoteSentAt !== null && meSentAt !== null) {
      // 同じ音声offsetの受付差を測る。sendAudio内の同期処理完了時刻は使わない。
      maxClockSkewMs = Math.max(maxClockSkewMs, Math.abs(remoteSentAt - meSentAt))
    }
  }
  await delay(startedAt + durationMs - performance.now())
  return {
    remoteFrames: remoteFrames.length,
    meFrames: meFrames.length,
    maxCadenceDriftMs,
    maxClockSkewMs,
    durationMs,
    droppedFrames:
      (Buffer.concat(remoteFrames).equals(remotePcm) ? 0 : 1) +
      (Buffer.concat(meFrames).equals(mePcm) ? 0 : 1)
  }
}

export function framingIsExact(pcm: Buffer, sampleRate: number, cadenceMs: 20 | 50): boolean {
  const frames = framePcmExact(pcm, sampleRate, cadenceMs)
  return sha256(Buffer.concat(frames)) === sha256(pcm)
}

function normalizedContent(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/gu, ' ')
}

export function transcriptDigest(events: readonly AcceptedFinal[]): string {
  return sha256(JSON.stringify(events.map((event) => ({
    track: event.track,
    lang: event.normalizedLang ?? null,
    text: normalizedContent(event.text)
  }))))
}

export interface TranslationDigestRecord {
  readonly track: ReplayTrack
  readonly id: string
  readonly target: Lang
  readonly text: string
}

export function translationDigest(records: readonly TranslationDigestRecord[]): string {
  return sha256(JSON.stringify(records.map((record) => ({
    track: record.track,
    target: record.target,
    text: normalizedContent(record.text)
  }))))
}

export function classifyFinals(input: {
  readonly finals: readonly ReplayFinal[]
  readonly remotePcm: Buffer
  readonly mePcm: Buffer
  readonly sampleRate: number
  readonly myLanguage: Lang
  readonly meetingLanguage: ListenLang
  readonly arbiter: ArbiterConfig
  readonly echo: CrossLaneEchoConfig
  readonly correlation: PcmCorrelationConfig
}): ScenarioClassification {
  const evidence = new CrossLanePcmEvidence(
    Math.max(input.remotePcm.byteLength, input.mePcm.byteLength) / 2 / input.sampleRate * 1_000 + 1,
    input.correlation
  )
  evidence.push('remote', 0, input.remotePcm)
  evidence.push('me', 0, input.mePcm)
  const arbiter = new LogArbiter(input.arbiter)
  const remoteAccepted: AcceptedFinal[] = []
  const meAccepted: AcceptedFinal[] = []
  let meEchoDropped = 0
  let gatedDrops = 0

  const ordered = [...input.finals].sort((left, right) =>
    left.startMs - right.startMs || left.endMs - right.endMs || left.id.localeCompare(right.id)
  )
  for (const event of ordered.filter((candidate) => candidate.track === 'remote')) {
    if (gateSttEvent({
      speaker: 'remote', isFinal: true, text: event.text, lang: event.lang
    }, input.myLanguage, input.meetingLanguage) === 'drop') {
      gatedDrops++
      continue
    }
    if (arbiter.judgeRemote(event.text, event.observedAtMs) !== 'accept') continue
    const accepted = { ...event, normalizedLang: normalizeLang(event.lang) }
    remoteAccepted.push(accepted)
    arbiter.rememberRemote(event.text, event.observedAtMs)
  }

  const remoteTimeline: AudioTimelineTranscript[] = remoteAccepted.map((event) => ({
    id: event.id,
    text: event.text,
    startMs: event.startMs,
    endMs: event.endMs
  }))
  for (const event of ordered.filter((candidate) => candidate.track === 'me')) {
    if (gateSttEvent({
      speaker: 'me', isFinal: true, text: event.text, lang: event.lang
    }, input.myLanguage, input.meetingLanguage) === 'drop') {
      gatedDrops++
      continue
    }
    const timeline: AudioTimelineTranscript = {
      id: event.id,
      text: event.text,
      startMs: event.startMs,
      endMs: event.endMs
    }
    const verdict = arbiter.judgeMe(event.text, event.observedAtMs)
    const crossLaneEcho = isCrossLaneTranscriptEcho(
      timeline,
      remoteTimeline,
      input.echo,
      (candidate, reference) => evidence.correlated(candidate, reference)
    )
    // Product Listen ignores text-only drop-reverse when an audio timeline exists.
    if (verdict === 'drop-echo' || crossLaneEcho) {
      meEchoDropped++
      continue
    }
    meAccepted.push({ ...event, normalizedLang: normalizeLang(event.lang) })
  }
  return { remoteAccepted, meAccepted, meEchoDropped, gatedDrops }
}

function checkCount(actual: number, expected: CountExpectation, code: string, failures: string[]): void {
  if (expected.exact !== undefined && actual !== expected.exact) failures.push(code)
  if (expected.min !== undefined && actual < expected.min) failures.push(code)
}

export function evaluateScenario(
  metrics: ScenarioMetrics,
  expected: CorpusScenarioExpectation,
  requireDigests: boolean
): readonly string[] {
  const failures: string[] = []
  checkCount(metrics.remoteAccepted, expected.remoteAccepted, 'remote_accepted', failures)
  checkCount(metrics.meAccepted, expected.meAccepted, 'me_accepted', failures)
  checkCount(metrics.meEchoDropped, expected.meEchoDropped, 'me_echo_dropped', failures)
  checkCount(metrics.remoteTranslations, expected.remoteTranslations, 'remote_translations', failures)
  checkCount(metrics.meTranslations, expected.meTranslations, 'me_translations', failures)
  if (metrics.maxSttFinalLatencyMs > expected.maxSttFinalLatencyMs) failures.push('stt_latency')
  if (metrics.maxTranslationRequestLatencyMs > expected.maxTranslationRequestLatencyMs) {
    failures.push('translation_latency')
  }
  if (metrics.aecProcessingLatencyMs > expected.maxAecProcessingLatencyMs) {
    failures.push('aec_latency')
  }
  if (metrics.maxCadenceDriftMs > expected.maxCadenceDriftMs) failures.push('cadence_drift')
  if (metrics.clockSkewMs > expected.maxClockSkewMs) failures.push('clock_skew')
  if (metrics.droppedFrames > expected.maxDroppedFrames) failures.push('dropped_frames')
  if (metrics.processLeaks > expected.maxProcessLeaks) failures.push('process_leaks')
  if (metrics.translationFailures > expected.maxTranslationFailures) {
    failures.push('translation_failures')
  }
  if (metrics.aecDroppedFrames > expected.maxAecDroppedFrames) {
    failures.push('aec_dropped_frames')
  }
  if (metrics.aecInputFrames !== metrics.aecOutputFrames) failures.push('aec_frame_count')
  if (metrics.legacySaturatedSamples !== expected.legacySaturatedSamples) {
    failures.push('legacy_saturated_samples')
  }
  if (!metrics.reframe20Exact) failures.push('reframe_20')
  if (!metrics.reframe50Exact) failures.push('reframe_50')
  for (const key of [
    'remoteTranscriptSha256', 'meTranscriptSha256', 'remoteTranslationSha256',
    'meTranslationSha256', 'aecInputSha256', 'meSttInputSha256'
  ] as const) {
    const expectedDigest = expected.digests[key]
    if (requireDigests && expectedDigest === null) failures.push(`digest_unset_${key}`)
    if (expectedDigest !== null && !expectedDigest.includes(metrics.digests[key])) {
      failures.push(`digest_mismatch_${key}`)
    }
  }
  return failures
}

export function fileForScenario(
  scenario: CorpusScenario,
  audio: ReadonlyMap<string, CorpusAudio>,
  track: ReplayTrack
): CorpusAudio {
  const id = track === 'remote' ? scenario.remoteFileId : scenario.meFileId
  const found = audio.get(id)
  if (!found || found.entry.track !== track) throw new CorpusContractError('scenario_audio_missing')
  return found
}

export function readManifestOnly(path: string): {
  readonly manifest: LocalCorpusManifest
  readonly manifestSha256: string
} {
  const bytes = readFileSync(path)
  let parsed: unknown
  try {
    parsed = JSON.parse(bytes.toString('utf8'))
  } catch {
    throw new CorpusContractError('manifest_json')
  }
  return { manifest: parseLocalCorpusManifest(parsed), manifestSha256: sha256(bytes) }
}

export function existingRegularExecutable(path: string): boolean {
  try {
    const stat = statSync(path)
    return stat.isFile() && (stat.mode & 0o111) !== 0
  } catch {
    return false
  }
}

export function existingRegularFile(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}
