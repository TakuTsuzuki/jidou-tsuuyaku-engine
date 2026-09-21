/**
 * S63-6: 現行Apple SpeechAnalyzer経路のOWNERローカルコーパス資格判定。
 * ここには実helperを起動しない純粋な判定だけを置く(前提不足のreasonCode、
 * manifestの`appleBaseline`閉shape解釈、scenario合否、gate全体の確定)。
 * 本文(転写・訳文)はこのmoduleを通らない。数値とSHA-256だけを扱う。
 */
import { statSync } from 'node:fs'
import {
  CorpusContractError,
  existingRegularExecutable,
  existingRegularFile,
  parseScenarioExpectation,
  type CorpusScenarioExpectation,
  type ScenarioMetrics
} from './local-corpus-replay-lib'
import type { Lang } from '../src/shared/types'

/** 製品のApple対応言語。SpeechAnalyzerに安全な`auto`はないので必ず具体言語を持つ。 */
const APPLE_LANGUAGES = new Set<string>([
  'en', 'ja', 'zh', 'ko', 'es', 'fr', 'de', 'pt', 'hi', 'id', 'vi', 'ar'
])

export type AppleGateStatus = 'GREEN' | 'RED'

export interface AppleGateEnvironment {
  readonly workspaceRoot?: string
  readonly corpusRoot?: string
  readonly manifestPath?: string
  readonly aecBin?: string
  readonly appleSttBin?: string
  readonly translateBin?: string
}

export interface AppleGateProbe {
  readonly directory: (path: string) => boolean
  readonly file: (path: string) => boolean
  readonly executable: (path: string) => boolean
}

function existingDirectory(path: string): boolean {
  try {
    // 実体のないpathとファイルを区別する。symlink・権限の厳密検査はcorpus loaderが行う。
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

export const defaultAppleGateProbe: AppleGateProbe = {
  directory: existingDirectory,
  file: existingRegularFile,
  executable: existingRegularExecutable
}

/**
 * 実行前に確定できる前提不足を1つだけ返す。存在しない前提を後続のhelper起動で
 * 曖昧なerrorにせず、build-edition.shが読める固定codeにする。
 */
export function missingApplePrerequisite(
  environment: AppleGateEnvironment,
  probe: AppleGateProbe = defaultAppleGateProbe
): string | null {
  if (!environment.workspaceRoot) return 'missing_workspace_root'
  if (!environment.corpusRoot || !probe.directory(environment.corpusRoot)) {
    return 'missing_local_corpus'
  }
  if (!environment.manifestPath || !probe.file(environment.manifestPath)) {
    return 'missing_corpus_manifest'
  }
  if (!environment.aecBin || !probe.executable(environment.aecBin)) return 'missing_aec_binary'
  if (!environment.appleSttBin || !probe.executable(environment.appleSttBin)) {
    return 'missing_apple_stt_helper'
  }
  if (!environment.translateBin || !probe.executable(environment.translateBin)) {
    return 'missing_translation_helper'
  }
  return null
}

/**
 * 認識器由来のdigestをどう扱うか。
 * `gating`=旧Whisper gateと同じexact allowlist一致を要求する(決定的な認識器向け)。
 * `record-only`=一致を要求せず証跡に残すだけ。**音声経路のdigest
 * (`aecInputSha256`/`meSttInputSha256`)は policy に関わらず常にexact一致を要求する**。
 * Apple SpeechAnalyzerは同一入力でも確定の分割と語が run ごとに揺れる実測があるため、
 * 本コーパスは`record-only`+件数帯+不変条件で回帰を判定する
 * (根拠と実測は runlogs/RUNLOG-LOCAL-CORPUS-APPLE-2026-09-20.md)。
 */
export type RecognizerDigestPolicy = 'gating' | 'record-only'

export interface AppleScenarioExpectation {
  /** 旧gateと同じ受理条件(件数・latency・drop・leak・digest)。 */
  readonly core: CorpusScenarioExpectation
  readonly recognizerDigestPolicy: RecognizerDigestPolicy
  /** 件数の上限。coreのmin/exactと合わせて帯にし、重複・ループ確定を捕まえる。 */
  readonly maxRemoteAccepted: number
  readonly maxMeAccepted: number
  /** finalが最後の音声位置まで届かず残した時間。Appleは自前endpointingなので上限で測る。 */
  readonly maxRemoteFinalizationLagMs: number
  readonly maxMeFinalizationLagMs: number
  /** 採用済みmeのうちremoteと音響的に一致した窓の数。常に0を要求する。 */
  readonly maxMeLeakWindows: number
}

/** 認識器由来のdigest失敗だけを表す。音声経路のdigestはここに含めない。 */
const RECOGNIZER_DIGEST_FAILURE =
  /^digest_(mismatch|unset)_(remote|me)(Transcript|Translation)Sha256$/u

export interface AppleScenarioBaseline {
  readonly id: string
  readonly languages: {
    readonly remote: Lang
    readonly me: Lang
    readonly remoteTranslationTarget: Lang
    readonly meTranslationTarget: Lang
  }
  readonly expected: AppleScenarioExpectation
}

export interface AppleBaseline {
  readonly recordedAt: string
  readonly engine: 'apple-speechanalyzer-on-device'
  readonly consent: string
  readonly ownerEyeball: string
  readonly scenarios: readonly AppleScenarioBaseline[]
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

function finite(value: unknown, code: string, minimum = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum) {
    throw new CorpusContractError(code)
  }
  return value
}

function language(value: unknown, code: string): Lang {
  const candidate = text(value, code)
  if (!APPLE_LANGUAGES.has(candidate)) throw new CorpusContractError(code)
  return candidate as Lang
}

/** manifestの`appleBaseline`を閉shapeで読む。未知fieldも`auto`も受理しない。 */
export function parseAppleBaseline(value: unknown): AppleBaseline {
  const source = record(value, 'apple_baseline_not_object')
  exactKeys(
    source,
    ['recordedAt', 'engine', 'consent', 'ownerEyeball', 'scenarios'],
    'apple_baseline_fields'
  )
  if (source.engine !== 'apple-speechanalyzer-on-device') {
    throw new CorpusContractError('apple_baseline_engine')
  }
  if (!Array.isArray(source.scenarios) || source.scenarios.length === 0) {
    throw new CorpusContractError('apple_baseline_scenarios')
  }
  const scenarios = source.scenarios.map((entry): AppleScenarioBaseline => {
    const scenario = record(entry, 'apple_baseline_scenario_not_object')
    exactKeys(scenario, ['id', 'languages', 'expected'], 'apple_baseline_scenario_fields')
    const languages = record(scenario.languages, 'apple_baseline_languages')
    exactKeys(
      languages,
      ['remote', 'me', 'remoteTranslationTarget', 'meTranslationTarget'],
      'apple_baseline_language_fields'
    )
    const expected = record(scenario.expected, 'apple_baseline_expected')
    exactKeys(
      expected,
      ['core', 'recognizerDigestPolicy', 'maxRemoteAccepted', 'maxMeAccepted',
        'maxRemoteFinalizationLagMs', 'maxMeFinalizationLagMs', 'maxMeLeakWindows'],
      'apple_baseline_expected_fields'
    )
    if (expected.recognizerDigestPolicy !== 'gating' &&
        expected.recognizerDigestPolicy !== 'record-only') {
      throw new CorpusContractError('apple_baseline_digest_policy')
    }
    return {
      id: text(scenario.id, 'apple_baseline_scenario_id'),
      languages: {
        remote: language(languages.remote, 'apple_baseline_remote_language'),
        me: language(languages.me, 'apple_baseline_me_language'),
        remoteTranslationTarget: language(
          languages.remoteTranslationTarget,
          'apple_baseline_remote_translation_target'
        ),
        meTranslationTarget: language(
          languages.meTranslationTarget,
          'apple_baseline_me_translation_target'
        )
      },
      expected: {
        core: parseScenarioExpectation(expected.core),
        recognizerDigestPolicy: expected.recognizerDigestPolicy,
        maxRemoteAccepted: finite(expected.maxRemoteAccepted, 'apple_baseline_max_remote_accepted'),
        maxMeAccepted: finite(expected.maxMeAccepted, 'apple_baseline_max_me_accepted'),
        maxRemoteFinalizationLagMs: finite(
          expected.maxRemoteFinalizationLagMs,
          'apple_baseline_remote_finalization_lag'
        ),
        maxMeFinalizationLagMs: finite(
          expected.maxMeFinalizationLagMs,
          'apple_baseline_me_finalization_lag'
        ),
        maxMeLeakWindows: finite(expected.maxMeLeakWindows, 'apple_baseline_me_leak_windows')
      }
    }
  })
  if (new Set(scenarios.map((entry) => entry.id)).size !== scenarios.length) {
    throw new CorpusContractError('apple_baseline_duplicate_scenario')
  }
  return {
    recordedAt: text(source.recordedAt, 'apple_baseline_recorded_at'),
    engine: 'apple-speechanalyzer-on-device',
    consent: text(source.consent, 'apple_baseline_consent'),
    ownerEyeball: text(source.ownerEyeball, 'apple_baseline_owner_eyeball'),
    scenarios
  }
}

/** Apple経路の実測値。本文を持たず、件数・時間・SHA-256だけで構成する。 */
export interface AppleScenarioMetrics extends Omit<ScenarioMetrics, 'meVadAbsMinRms'> {
  readonly remoteLocale: string
  readonly meLocale: string
  /** 最後のvolatile末尾がfinalで覆われなかった時間(欠落したfinalの尺度)。 */
  readonly remoteFinalizationLagMs: number
  readonly meFinalizationLagMs: number
  /** 採用meのうちremoteと音響相関した窓。lane裁定後の残留漏れ。 */
  readonly meLeakWindows: number
  readonly sttFinalLatencyP50Ms: number
  readonly sttFinalLatencyP95Ms: number
}

export function evaluateAppleScenario(
  metrics: AppleScenarioMetrics,
  expected: AppleScenarioExpectation,
  evaluateCore: (
    metrics: ScenarioMetrics,
    expected: CorpusScenarioExpectation,
    requireDigests: boolean
  ) => readonly string[]
): readonly string[] {
  const core = evaluateCore({ ...metrics, meVadAbsMinRms: 0 }, expected.core, true)
  // `record-only`でも音声経路のdigest(AEC入力・me STT入力)は落とさない。
  const failures = expected.recognizerDigestPolicy === 'gating'
    ? [...core]
    : core.filter((failure) => !RECOGNIZER_DIGEST_FAILURE.test(failure))
  if (metrics.remoteAccepted > expected.maxRemoteAccepted) failures.push('remote_accepted_over')
  if (metrics.meAccepted > expected.maxMeAccepted) failures.push('me_accepted_over')
  if (metrics.remoteFinalizationLagMs > expected.maxRemoteFinalizationLagMs) {
    failures.push('remote_finalization_lag')
  }
  if (metrics.meFinalizationLagMs > expected.maxMeFinalizationLagMs) {
    failures.push('me_finalization_lag')
  }
  if (metrics.meLeakWindows > expected.maxMeLeakWindows) failures.push('me_leak_windows')
  return failures
}

export interface AppleGateScenarioReport {
  readonly scenarioId: string
  readonly status: 'PASS' | 'RED'
  readonly failures: readonly string[]
  readonly metrics: AppleScenarioMetrics
}

export interface AppleGateReport {
  readonly schemaVersion: 2
  readonly status: AppleGateStatus
  readonly tier: 'owner-local'
  readonly profile: 'owner-release'
  readonly engine: 'apple-speechanalyzer-on-device'
  readonly reasonCode: string | null
  readonly manifestSha256: string | null
  readonly apple: AppleHelperEvidence | null
  readonly baselineRecordedAt: string | null
  readonly scenarios: readonly AppleGateScenarioReport[]
  readonly contentFieldsEmitted: 0
  readonly externalTransmissions: 0
}

export interface AppleHelperEvidence {
  readonly sttHelperSha256: string
  readonly translateHelperSha256: string
  readonly aecHelperSha256: string
  /** locale→readiness。`installed`以外はREDにする。 */
  readonly assets: Readonly<Record<string, string>>
}

/**
 * 全scenarioの実PASSだけをGREENにする。scenario 0件、前提不足、baseline不在は
 * すべてRED(非ゼロ終了)。ここで初めてbuild可否が決まる。
 */
export function decideAppleGate(input: {
  readonly reasonCode: string | null
  readonly scenarios: readonly { readonly status: 'PASS' | 'RED' }[]
}): { readonly status: AppleGateStatus; readonly reasonCode: string | null; readonly exitCode: 0 | 1 } {
  if (input.reasonCode) return { status: 'RED', reasonCode: input.reasonCode, exitCode: 1 }
  if (input.scenarios.length === 0) {
    return { status: 'RED', reasonCode: 'no_scenario_executed', exitCode: 1 }
  }
  if (input.scenarios.some((scenario) => scenario.status === 'RED')) {
    return { status: 'RED', reasonCode: 'scenario_failed', exitCode: 1 }
  }
  return { status: 'GREEN', reasonCode: null, exitCode: 0 }
}

/** manifestのscenario集合とbaselineの対応。欠けたらREDのcodeを返す。 */
export function matchBaselineScenarios(
  scenarioIds: readonly string[],
  baseline: AppleBaseline
): string | null {
  for (const id of scenarioIds) {
    if (!baseline.scenarios.some((scenario) => scenario.id === id)) {
      return 'apple_baseline_scenario_missing'
    }
  }
  return null
}

export function percentile(values: readonly number[], fraction: number): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((left, right) => left - right)
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1))
  return sorted[index]
}
