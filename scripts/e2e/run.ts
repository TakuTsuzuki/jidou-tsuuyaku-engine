import { execFile, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import {
  auditTranscriptJournal,
  type TranscriptJournalEntry
} from '../../src/shared/transcriptAudit'
import { parse as parseEnvFile } from 'dotenv'
import { promisify } from 'node:util'
import { config } from '../../src/main/config'
import type { AppStatus, TranscriptSegment } from '../../src/shared/types'
import { resolveScriptVirtualMic } from '../lib/virtualMic'
import { recordGateRun } from '../release-gates.mjs'
import { describeInput, readDefaultInput, waitForDefaultInput } from './lib/defaultInput'
import { DevApp, E2E_BASE_URL, startDevApp } from './lib/dev-app'
import { requireAppleSpeech } from './lib/speechPreflight'
import { checkName, resolveE2eProfile } from './profile'
import { budgetReviewFixtures, matchesBudgetReviewFixture } from './translation-fixture'

const execFileAsync = promisify(execFile)
const root = resolve(__dirname, '../..')
const fixturesDir = join(root, 'scripts/e2e/fixtures')
const audioPlayPath = join(root, 'vendor/bin/audio-play')
const baseUrl = E2E_BASE_URL
const virtualMic = resolveScriptVirtualMic(root)
const profile = resolveE2eProfile(process.env.JIDO_E2E_PROFILE)
const jaFixturePattern = /予算|レビュー/
// V11専用の別文言(V12=liveのS-T meセグメントと同一文言だと重複統合S3-8に吸収されるため。
// この文言はV11でしか注入しないので、me確定の判定はテキスト一致だけで足りる=新ID不要)
const ja2FixturePattern = /契約|条件/
const en2FixturePattern = /contract|terms|confirm/i
/**
 * V11 speaking中(S4-2v3)専用の第3文言。V1/V5と同じenPcm(budget/Friday)を使うと、
 * 直前のV8 liveでAIが発話したjaPcmの英訳と語彙が重なり(実測containment 5/9=0.556)、
 * S19-1のAI送出窓+8s tail内に確定が入った場合にdrop-echoへ誤爆してフレークする
 */
const en3FixturePattern = /sales|conference|autumn/i
const zhFixturePattern = /预算|預算|审查|審査/
/**
 * 実運用のタップは無音も常時ストリームし音声クロックが実時間で進むが、E2E注入は
 * バースト到着でクロックが止まる。R17マージ窓(2s)を超える無音を注入間に挟んで
 * タップの連続性を模擬する(挟まないと再注入が直前セグメントへ結合され「新規final」に
 * ならない=E2E環境のアーティファクト)
 */
const meetingGapPcm = Buffer.alloc(3 * 16000 * 2)
/** V11(R21): 相手finalが注入完了からこの時間内に出ること(推論直列化D1の再発検知) */
const V11_REMOTE_FINAL_DEADLINE_MS = 5_000

interface ListenChannelFlow {
  ingestFrames: number
  journalDropped: number
  sttConsumed: number
  finalsEmitted: number
}

interface DebugState {
  status: AppStatus
  speakPhase: 'idle' | 'recording' | 'translating' | 'speaking' | 'live'
  rtAudioBytes: number
  liveEngine: 'simul' | 'realtime'
  flow?: {
    micFramesIn: number
    gateFramesOut: number
    rtAudioBytes: number
    /** S33-4b: ネイティブ再生への受領チャンク(旧rendererChunksOut+workletPushedの後継) */
    playerChunksOut: number
    /** S33-4b: ネイティブ再生の排水フレーム(表示用) */
    playedFrames: number
    underruns: number
    rebuffers: number
  }
  listenFlow?: { remote: ListenChannelFlow; me: ListenChannelFlow }
  segments: TranscriptSegment[]
}

type Outcome = '✅' | '❌' | 'SKIP'
interface CheckResult {
  check: string
  outcome: Outcome
  detail: string
}

/**
 * S66-4/AP-90: アプリ(main)が実際に見るのと同じ供給元だけを資格情報として数える。
 * mainは`dotenv/config`で.envを読み、既存の環境変数を上書きしない。
 */
function providerCredentialSource(): 'env' | '.env' | null {
  if ((process.env.OPENAI_API_KEY ?? '').trim().length > 0) return 'env'
  const envFile = join(root, '.env')
  if (!existsSync(envFile)) return null
  const parsed = parseEnvFile(readFileSync(envFile))
  return (parsed.OPENAI_API_KEY ?? '').trim().length > 0 ? '.env' : null
}

/** 失敗理由を「liveに入れなかった」で止めず、状態正本の入場理由まで出す。 */
function describeProcessing(status: AppStatus): string {
  const state = status.processingState
  const entry = state.kind === 'local' ? `/${state.entry.kind}${'action' in state.entry ? `:${state.entry.action}` : ''}` : ''
  return `${state.kind}${entry}`
}

let dev: DevApp | null = null
const results: CheckResult[] = []
const startedAt = new Date()

async function main(): Promise<void> {
  const offlineProofPassed = await verifyOfflineEgress()
  console.log('[preflight] checking on-device speech assets and Apple FM')
  // V1/V11 が使う相手言語と自分の言語(en/zh → ja)
  await requireAppleSpeech(['en', 'zh', 'ja'])
  if (!existsSync(audioPlayPath)) {
    throw new Error(`required helper is missing: ${audioPlayPath}`)
  }

  if (profile.kind === 'local') {
    // S30-1: localのLLMはApple Foundation Models。probeで可用性を前提確認する
    if (!(await hasAppleFm())) {
      throw new Error('[local preflight] Apple Intelligence(Foundation Models)が利用できません')
    }
    console.log(`[local preflight] Apple FM ✅ ${config.appleFm.label}`)
  }

  // S66-4/AP-90: cloudプロファイルのV8(同時通訳)はprovider credentialが要る。
  // 無いまま走らせると3分待ってから「liveに入れない」だけの❌になり、原因(キー未設定)が
  // 結果に出ないまま「cloudを検証した」と読めてしまう。cloudを名乗る前に確かめる。
  if (profile.kind === 'cloud') {
    const source = providerCredentialSource()
    if (!source) {
      throw new Error([
        '[preflight] cloudプロファイルにprovider credentialがありません(同時通訳=V8を検証できません)。',
        `OPENAI_API_KEY を環境変数か ${join(root, '.env')} に設定してください`,
        '(.envで値が # でコメントアウトされていると空として読まれます)。',
        'クラウドを使わない検証は JIDO_E2E_PROFILE=local で実行してください。'
      ].join('\n'))
    }
    console.log(`[preflight] provider credential ✅ (${source})`)
  }

  console.log('[preflight] both translation directions are required (SKIP disabled)')

  const { enPcm, jaPcm, ja2Pcm, en2Pcm, en3Pcm, zhPcm, jaWav } = generateFixtures()

  console.log(
    `[startup] JIDO_E2E=1 JIDO_E2E_MIC=off JIDO_E2E_FEED_DEVICE="${virtualMic}"${profile.kind === 'local' ? ' JIDO_PROCESSING_MODE=local' : ''} npm run dev`
  )
  dev = await startDevApp(root, {
    JIDO_E2E: '1',
    JIDO_VIRTUAL_MIC: virtualMic,
    JIDO_E2E_FEED_DEVICE: virtualMic,
    // S9-7 v3: 注入E2Eでは実マイク取込を完全停止する。実マイクが生きていると部屋の実音声が
    // meレーンへ書き起こされ、R17結合で注入フィクスチャと合体する(V13監査で実検出。
    // liveレーン=V8はJIDO_E2E_FEED_DEVICEの直接取込なので影響しない)
    JIDO_E2E_MIC: 'off',
    // S32-1: E2EのSTTは常にlocalWhisper強制。実APIへ注入音声を流さず(課金・非決定性の排除)、
    // オフラインプロファイルでも従来どおり緑を維持する
    JIDO_STT_ENGINE: 'localWhisper',
    ...profile.devEnv
  })

  await waitForState(60_000)
  console.log('[startup] debug API ✅ http://127.0.0.1:8299/state')

  let localLlmPassed = true
  if (profile.kind === 'local') {
    // S30-1: localのLLMはApple Foundation Models(probe+アダプタ初期化を待つ)
    const localState = await waitForStateCondition(
      (state) => state.status.llmEngine === config.appleFm.label,
      60_000
    )
    localLlmPassed = !!localState
    results.push({
      check: checkName(profile, 'llmEngine'),
      outcome: localLlmPassed ? '✅' : '❌',
      detail: localLlmPassed
        ? config.appleFm.label
        : `expected ${config.appleFm.label}, got ${(await getState()).status.llmEngine ?? 'undefined'}`
    })
  }

  await postJson('/listen-start', { meetingLang: 'en', myLang: 'ja' })
  console.log('[V1] injecting English meeting PCM')
  await postPcm('/inject/meeting?finalize=1', enPcm)
  const v1Segment = await waitForSegment(
    (segment) =>
      segment.lang === 'en' && /budget|friday/i.test(segment.text),
    40_000
  )
  const v1Stt = !!v1Segment
  results.push({
    check: checkName(profile, 'V1'),
    outcome: v1Stt ? '✅' : '❌',
    detail: v1Segment ? `en: ${oneLine(v1Segment.text)}` : 'matching en final segment not found'
  })

  let v1Translation = false
  if (v1Segment) {
    const translated = await waitForSegment(
      (segment) => segment.id === v1Segment.id && segment.translationStates?.ja === 'done' &&
        matchesBudgetReviewFixture(segment.translations?.ja, 'ja'),
      40_000
    )
    v1Translation = !!translated
    if (!translated) {
      // 診断: 失敗時は/stateの生データを出す(何が入っていたかの証拠)
      const snapshot = await getState().catch(() => null)
      console.log('[V1 translation DEBUG] state =', JSON.stringify(snapshot, null, 1).slice(0, 2000))
      console.log('[V1 translation DEBUG] v1Segment.id =', v1Segment.id)
    }
    results.push({
      check: checkName(profile, 'V1 translation'),
      outcome: translated ? '✅' : '❌',
      detail: translated?.translations?.ja
        ? `ja: ${oneLine(translated.translations.ja)}`
        : 'Japanese translation did not finish with the expected budget/review/next Friday facts'
    })
  } else {
    results.push({
      check: checkName(profile, 'V1 translation'),
      outcome: '❌',
      detail: 'V1 STT did not produce a target segment'
    })
  }

  console.log('[V2] injecting Japanese mic PCM (Speak idle / Listen active)')
  await postPcm('/inject/mic?finalize=1', jaPcm)
  const v2Segment = await waitForSegment(
    (segment) => segment.speaker === 'me' && jaFixturePattern.test(segment.text),
    40_000
  )
  const v2Stt = !!v2Segment
  results.push({
    check: checkName(profile, 'V2'),
    outcome: v2Stt ? '✅' : '❌',
    detail: v2Segment ? `me/ja: ${oneLine(v2Segment.text)}` : 'matching me final segment not found'
  })

  let v2Translation = false
  if (v2Segment) {
    const translated = await waitForSegment(
      (segment) => segment.id === v2Segment.id && segment.translationStates?.en === 'done' &&
        matchesBudgetReviewFixture(segment.translations?.en, 'en'),
      40_000
    )
    v2Translation = !!translated
    results.push({
      check: checkName(profile, 'V2 translation'),
      outcome: translated ? '✅' : '❌',
      detail: translated?.translations?.en
        ? `en: ${oneLine(translated.translations.en)}`
        : 'English translation did not finish with the expected budget/review/next Friday facts'
    })
  } else {
    results.push({
      check: checkName(profile, 'V2 translation'),
      outcome: '❌',
      detail: 'V2 STT did not produce a target segment'
    })
  }

  const beforeV5 = (await getState()).segments.length
  console.log('[V5] forcing speaking phase, then waiting 25 seconds')
  await postJson('/debug/force-phase', { phase: 'speaking' })
  await delay(25_000)
  // ウォッチドッグ30s+負荷時のタイマー遅延に対し十分な余裕を取る(10sではフレークした実績)
  const phaseRecovered = await waitForStateCondition((state) => state.speakPhase === 'idle', 20_000)
  await postPcm('/inject/meeting', meetingGapPcm)
  await postPcm('/inject/meeting?finalize=1', enPcm)
  const segmentRecovered = await waitForStateCondition(
    (state) => state.segments.length > beforeV5,
    40_000
  )
  const recovered = !!phaseRecovered && !!segmentRecovered
  results.push({
    check: checkName(profile, 'V5'),
    outcome: recovered ? '✅' : '❌',
    detail: recovered
      ? 'speaking returned to idle and a new final segment was observed'
      : `idle=${!!phaseRecovered}, new final segment=${!!segmentRecovered}`
  })

  const beforeV8 = await getState()
  const existingSegmentIds = new Set(beforeV8.segments.map((segment) => segment.id))
  let v8Passed = false
  let liveStopped: DebugState | null = null
  let liveEnginePassed = true
  let inputRestoredAfterV8 = true

  // S30-6: ローカルモードでは同時通訳を提供しない(性能不足のためのユーザー仕様決定)。
  // localプロファイルのV8は「開始が拒否されidleに留まる」ことの検証に置き換える
  if (profile.kind === 'local') {
    console.log('[V8/S30-6] verifying live interpretation is rejected in local mode')
    await postJson('/speak/live', { on: true })
    const enteredLive = await waitForStateCondition((state) => state.speakPhase === 'live', 5_000)
    const stayed = (await getState()).speakPhase === 'idle'
    v8Passed = !enteredLive && stayed
    liveStopped = await getState()
    results.push({
      check: checkName(profile, 'V8 live拒否(S30-6)'),
      outcome: v8Passed ? '✅' : '❌',
      detail:
        !enteredLive && stayed
          ? 'live start rejected in local mode (stayed idle)'
          : `enteredLive=${!!enteredLive}, phase=${(await getState()).speakPhase}`
    })
  } else {
  // S9-2b: 画面と同じ入口で始める。S61 以降 Boost は会議開始の事実から調停されるので、/listen-start の直接起動に
  // /speak/live を重ねると処理が端末内のまま S30-6 で断られる(9/17 の Boost 再設計以降 master でも ❌ だった)。
  // 会議の開始 → 「クラウド」ボタン → 同時通訳スイッチ、の順に画面の IPC と同じ関数を通す
  const inputBeforeV8 = readDefaultInput(root)
  await postJson('/listen-stop', {})
  await postJson('/ui/meeting-start', {})
  await postJson('/ui/processing-mode', { mode: 'cloud' })
  const boosted = await waitForStateCondition((state) => state.status.processingState.kind === 'boost_active', 30_000)
  console.log(`[V8/V12] Boost ${boosted ? 'active' : `not active (${describeProcessing((await getState()).status)})`}`)
  console.log(`[V8/V12] starting live interpreter session with native virtual-mic feed (${virtualMic})`)
  await postJson('/ui/simultaneous', { on: true })
  const liveStarted = await waitForStateCondition((state) => state.speakPhase === 'live', 15_000)
  // S16-4: 製品は auto(キーあり)で realtime を選ぶ。JIDO_LIVE_ENGINE の指定があればそれ。
  // 0bfda60(9/11)で端末内プロファイル専用だった 'simul' の要求が cloud にも掛かり、表に出ない偽として残っていた
  const expectedEngine = process.env.JIDO_LIVE_ENGINE === 'simul' || process.env.JIDO_LIVE_ENGINE === 'realtime'
    ? process.env.JIDO_LIVE_ENGINE
    : 'realtime'
  liveEnginePassed = liveStarted?.liveEngine === expectedEngine
  results.push({
    check: checkName(profile, 'V8 エンジン'),
    outcome: liveEnginePassed ? '✅' : '❌',
    detail: `live engine=${liveStarted?.liveEngine ?? '(live に入らず)'}、期待=${expectedEngine}`
  })

  console.log(`[V8/V12] playing Japanese fixture to ${virtualMic}`)
  await execFileAsync(audioPlayPath, [virtualMic, jaWav, '1'], {
    timeout: 30_000,
    maxBuffer: 1024 * 1024
  })
  const audioReceived = await waitForStateCondition(
    (state) => state.rtAudioBytes > beforeV8.rtAudioBytes,
    30_000
  )

  await postJson('/ui/simultaneous', { on: false })
  liveStopped = await waitForStateCondition((state) => state.speakPhase === 'idle', 10_000)
  const v8Segment = await waitForSegment(
    (segment) =>
      !existingSegmentIds.has(segment.id) &&
      segment.speaker === 'me' &&
      segment.isFinal &&
      jaFixturePattern.test(segment.text),
    40_000
  )
  // S14-3(S33-4b): mic→gate→RT→ネイティブ再生受領の流量がすべて>0であること
  // (旧rendererChunksOutの後継=playerChunksOut。playedFramesは表示のみ=旧workletPushed相当)
  const flow = (audioReceived ?? beforeV8).flow
  const flowOk =
    !!flow &&
    flow.micFramesIn > (beforeV8.flow?.micFramesIn ?? 0) &&
    flow.gateFramesOut > (beforeV8.flow?.gateFramesOut ?? 0) &&
    flow.playerChunksOut > (beforeV8.flow?.playerChunksOut ?? 0)
  v8Passed = !!liveStarted && !!audioReceived && !!v8Segment && flowOk
  results.push({
    check: checkName(profile, 'V8'),
    outcome: v8Passed ? '✅' : '❌',
    detail: v8Passed
      ? `live, rtAudioBytes=${audioReceived!.rtAudioBytes}, flow(mic=${flow?.micFramesIn}/gate=${flow?.gateFramesOut}/out=${flow?.playerChunksOut}/played=${flow?.playedFrames}/underrun=${flow?.underruns}/rebuf=${flow?.rebuffers}), me/ja: ${oneLine(v8Segment!.text)}`
      : `live=${!!liveStarted}, rtAudioBytes=${audioReceived?.rtAudioBytes ?? beforeV8.rtAudioBytes}, flowOk=${flowOk}, me final=${!!v8Segment}, processing=${describeProcessing((await getState()).status)}`
  })
  results.push({
    check: checkName(profile, 'V8 idle復帰'),
    outcome: liveStopped ? '✅' : '❌',
    detail: liveStopped ? 'live returned to idle' : 'speak phase did not return to idle'
  })
  // 約束4: 会議を止めたら既定入力が同時通訳の前の値へ戻る(S6-8)
  await postJson('/ui/meeting-stop', {})
  const inputAfterV8 = await waitForDefaultInput(root, inputBeforeV8, 10_000)
  inputRestoredAfterV8 = inputAfterV8 === inputBeforeV8
  results.push({
    check: checkName(profile, 'V8 既定入力の復元'),
    outcome: inputRestoredAfterV8 ? '✅' : '❌',
    detail: inputRestoredAfterV8
      ? `元の ${describeInput(root, inputBeforeV8)} に戻った`
      : `元は ${describeInput(root, inputBeforeV8)}、停止後は ${describeInput(root, inputAfterV8)}`
  })
  // 以降の V11 は従来どおり直接起動の会議で検証する(画面の会議は上で止めた)
  await postJson('/listen-start', { meetingLang: 'en', myLang: 'ja' })
  await delay(1_500)
  }

  // --- V11 (R21/S14-5): 両者同時発話ロスレス ---
  const beforeV11 = await getState()
  const v11Existing = new Set(beforeV11.segments.map((segment) => segment.id))
  console.log('[V11] injecting meeting(en) and mic(ja) simultaneously')
  await postPcm('/inject/meeting', meetingGapPcm)
  await Promise.all([
    postPcm('/inject/meeting?finalize=1', en2Pcm),
    postPcm('/inject/mic?finalize=1', ja2Pcm)
  ])
  const v11InjectedAt = Date.now()
  const v11Remote = await waitForSegment(
    (segment) =>
      !v11Existing.has(segment.id) &&
      segment.speaker !== 'me' &&
      segment.lang === 'en' &&
      en2FixturePattern.test(segment.text),
    30_000
  )
  const v11RemoteMs = Date.now() - v11InjectedAt
  const v11RemoteFast = !!v11Remote && v11RemoteMs <= V11_REMOTE_FINAL_DEADLINE_MS
  // me確定は「新ID」を要求しない: R17(2s以内の同話者・同言語は直前finalへ結合)が働くと、
  // V11のme確定は既存セグメントIDへテキスト追記の形で現れる。特にlocalプロファイルは
  // V8がlive拒否検証(S30-6)でS17-7の結合連続性リセット(live離脱時のlastFinal破棄)を
  // 通らないため、V2以降のme finalが常に結合され新IDが構造的に出ない(2026-08-14実測:
  // my-u0へ「…予算のレビューを行います明日の午前中に契約の条件を確認します」と結合)。
  // ja2文言はV11でのみ注入するので、テキスト一致だけでロスレス(R21)の証明になる
  const v11Me = await waitForSegment(
    (segment) =>
      segment.speaker === 'me' &&
      segment.isFinal &&
      ja2FixturePattern.test(segment.text),
    60_000 // me確定はコールド時〜15s+全体負荷で30sを超えることがある(実測)。レイテンシ改善は次サイクル
  )
  results.push({
    check: checkName(profile, 'V11 同時発話'),
    outcome: v11Remote && v11Me && v11RemoteFast ? '✅' : '❌',
    detail: `remote final=${!!v11Remote}(${v11RemoteMs}ms<=${V11_REMOTE_FINAL_DEADLINE_MS}ms: ${v11RemoteFast}), me final=${!!v11Me}`
  })

  console.log('[V11] injecting meeting(en) during forced speaking phase (S4-2v3)')
  const v11Existing2 = new Set((await getState()).segments.map((segment) => segment.id))
  await postJson('/debug/force-phase', { phase: 'speaking' })
  await postPcm('/inject/meeting', meetingGapPcm)
  await postPcm('/inject/meeting?finalize=1', en3Pcm)
  const v11DuringSpeaking = await waitForSegment(
    (segment) =>
      !v11Existing2.has(segment.id) &&
      segment.speaker !== 'me' &&
      en3FixturePattern.test(segment.text),
    30_000
  )
  await postJson('/debug/force-phase', { phase: 'idle' })
  results.push({
    check: checkName(profile, 'V11 speaking中'),
    outcome: v11DuringSpeaking ? '✅' : '❌',
    detail: v11DuringSpeaking
      ? `remote final during speaking: ${oneLine(v11DuringSpeaking.text)}`
      : 'no remote final while phase was forced to speaking'
  })

  const v11Flow = (await getState()).listenFlow
  const v11FlowOk =
    !!v11Flow &&
    v11Flow.remote.journalDropped === 0 &&
    v11Flow.me.journalDropped === 0 &&
    v11Flow.remote.finalsEmitted > 0 &&
    v11Flow.me.finalsEmitted > 0
  results.push({
    check: checkName(profile, 'V11 流量'),
    outcome: v11FlowOk ? '✅' : '❌',
    detail: v11Flow
      ? `remote(in=${v11Flow.remote.ingestFrames}/dropped=${v11Flow.remote.journalDropped}/finals=${v11Flow.remote.finalsEmitted}), me(in=${v11Flow.me.ingestFrames}/dropped=${v11Flow.me.journalDropped}/finals=${v11Flow.me.finalsEmitted})`
      : 'listenFlow missing from /state'
  })

  // R23: 非既定ペア(相手=zh)でも同一経路が成立すること
  console.log('[V11] R23 non-default pair: meetingLang=zh')
  await postJson('/listen-stop', {})
  await postJson('/listen-start', { meetingLang: 'zh', myLang: 'ja' })
  await postPcm('/inject/meeting?finalize=1', zhPcm)
  const v11Zh = await waitForSegment(
    (segment) => segment.speaker !== 'me' && segment.lang === 'zh' && zhFixturePattern.test(segment.text),
    40_000
  )
  results.push({
    check: checkName(profile, 'V11 zh(R23)'),
    outcome: v11Zh ? '✅' : '❌',
    detail: v11Zh ? `zh: ${oneLine(v11Zh.text)}` : 'zh remote final not found'
  })
  const v11Passed = !!v11Remote && v11RemoteFast && !!v11Me && !!v11DuringSpeaking && v11FlowOk && !!v11Zh

  // S9-8(V13): 表示タイムライン監査。rendererへ流れた全TRANSCRIPT/TRANSLATIONイベントを
  // 同じreducerで再構成し、確定行の縮み・確定訳の消失(AP-33類)・done後の逆行を機械判定する。
  // 「伸び縮み」の実量(partial差し替え・速報訳置換)は統計としてレポートへ残す
  const journalResponse = await fetch(`${baseUrl}/transcript-journal`, {
    signal: AbortSignal.timeout(15_000)
  })
  const journal = (await journalResponse.json()) as {
    entries: TranscriptJournalEntry[]
    dropped: number
  }
  const audit = auditTranscriptJournal(journal.entries)
  const auditViolations = audit.issues.filter((issue) => issue.severity === 'violation')
  const auditReportPath = join(root, 'scripts/e2e/reports/transcript-audit.json')
  mkdirSync(join(root, 'scripts/e2e/reports'), { recursive: true })
  writeFileSync(
    auditReportPath,
    JSON.stringify({ generatedAt: new Date().toISOString(), dropped: journal.dropped, ...audit, journal: journal.entries }, null, 2)
  )
  const auditPassed = auditViolations.length === 0 && journal.dropped === 0
  results.push({
    check: checkName(profile, 'V13 表示監査'),
    outcome: auditPassed ? '✅' : '❌',
    detail:
      `events=${audit.stats.events} finals=${audit.stats.finalsSeen} partial更新=${audit.stats.partialUpdates}(縮み${audit.stats.partialShrinks}) ` +
      `速報置換=${audit.stats.provisionalReplacements} 違反=${auditViolations.length} notice=${audit.issues.length - auditViolations.length}` +
      (auditViolations.length > 0 ? ` 先頭: ${auditViolations[0].kind}@seq${auditViolations[0].seq}` : '') +
      ` (report: scripts/e2e/reports/transcript-audit.json)`
  })

  printResults()
  const passed =
    v1Stt &&
    v1Translation &&
    v2Stt &&
    v2Translation &&
    recovered &&
    v8Passed &&
    !!liveStopped &&
    v11Passed &&
    auditPassed &&
    localLlmPassed &&
    liveEnginePassed &&
    inputRestoredAfterV8 &&
    offlineProofPassed
  // S9-9: 発売の関門(端末内=約束1、cloud=約束3)。オフライン変種は同じ関門の別条件なので記録しない
  if (process.env.JIDO_E2E_OFFLINE !== '1') {
    recordGateRun({ repo: root, gate: profile.kind === 'local' ? 'e2e-local' : 'e2e-cloud', ok: passed, checks: results, startedAt })
  }
  console.log(`[exit] ${passed ? 0 : 1}`)
  process.exitCode = passed ? 0 : 1
}

async function verifyOfflineEgress(): Promise<boolean> {
  if (process.env.JIDO_E2E_OFFLINE !== '1') return true
  let blocked = false
  try {
    await fetch('https://api.openai.com/v1/models', {
      signal: AbortSignal.timeout(3_000)
    })
  } catch {
    blocked = true
  }
  results.push({
    check: '[offline] external egress blocked',
    outcome: blocked ? '✅' : '❌',
    detail: blocked
      ? 'api.openai.com was unreachable within the seatbelt sandbox'
      : 'api.openai.com was reachable; offline isolation is not proven'
  })
  return blocked
}

function generateFixtures(): { enPcm: Buffer; jaPcm: Buffer; ja2Pcm: Buffer; en2Pcm: Buffer; en3Pcm: Buffer; zhPcm: Buffer; jaWav: string } {
  mkdirSync(fixturesDir, { recursive: true })
  // R23: 既定ペア(en/ja)に加え非既定ペア(zh)のフィクスチャも常備する
  const combos = [
    { lang: 'en', voice: 'Samantha', phrase: budgetReviewFixtures[0].text },
    { lang: 'ja', voice: 'Kyoko', phrase: budgetReviewFixtures[1].text },
    { lang: 'ja2', voice: 'Kyoko', phrase: '明日の午前中に契約の条件を確認します' },
    { lang: 'en2', voice: 'Samantha', phrase: 'The contract terms will be confirmed tomorrow morning' },
    // en3はV11 speaking中専用: V8でAIが発話する訳文(budget/review/Friday系)と語彙を重ねない
    { lang: 'en3', voice: 'Samantha', phrase: 'The annual sales conference will take place this autumn' },
    { lang: 'zh', voice: 'Tingting', phrase: '我们下周五进行预算审查' }
  ] as const

  const pcm = {} as Record<'en' | 'ja' | 'ja2' | 'en2' | 'en3' | 'zh', Buffer>
  const wavPaths = {} as Record<'en' | 'ja' | 'ja2' | 'en2' | 'en3' | 'zh', string>
  for (const combo of combos) {
    const aiff = join(fixturesDir, `${combo.lang}.aiff`)
    const wav = join(fixturesDir, `${combo.lang}.wav`)
    const fallbackWav = join(fixturesDir, `seq-${combo.lang}.wav`)
    const reusable = [wav, fallbackWav].find((path) => {
      if (!existsSync(path)) return false
      return hasSpeechPcm(readFileSync(path))
    })
    if (reusable) {
      const bytes = readFileSync(reusable)
      pcm[combo.lang] = bytes.subarray(44)
      wavPaths[combo.lang] = reusable
      continue
    }
    for (const path of [aiff, wav]) {
      if (existsSync(path)) unlinkSync(path)
    }
    execFileSync('/usr/bin/say', ['-v', combo.voice, '-o', aiff, combo.phrase])
    execFileSync('/usr/bin/afconvert', [
      '--no-filler', '-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', aiff, wav
    ])
    const bytes = readFileSync(wav)
    if (!hasSpeechPcm(bytes)) {
      throw new Error(`say generated empty/silent audio fixture: ${wav}`)
    }
    pcm[combo.lang] = bytes.subarray(44)
    wavPaths[combo.lang] = wav
  }
  console.log(`[fixtures] ready en/ja/zh under ${fixturesDir}`)
  return { enPcm: pcm.en, jaPcm: pcm.ja, ja2Pcm: pcm.ja2, en2Pcm: pcm.en2, en3Pcm: pcm.en3, zhPcm: pcm.zh, jaWav: wavPaths.ja }
}

/** S30-1: Apple Foundation Models(Apple Intelligence)の可用性。ヘルパーは必要ならビルド */
async function hasAppleFm(): Promise<boolean> {
  try {
    if (!existsSync(config.appleFm.helperBin)) {
      execFileSync('swiftc', ['-O', config.appleFm.helperSrc, '-o', config.appleFm.helperBin], {
        timeout: 180_000
      })
    }
    const out = execFileSync(config.appleFm.helperBin, ['probe'], { timeout: 30_000 }).toString()
    return (JSON.parse(out.trim()) as { available?: boolean }).available === true
  } catch {
    return false
  }
}

async function getState(): Promise<DebugState> {
  const response = await fetch(`${baseUrl}/state`, { signal: AbortSignal.timeout(3000) })
  if (!response.ok) throw new Error(`GET /state returned ${response.status}: ${await response.text()}`)
  return (await response.json()) as DebugState
}

async function waitForState(timeoutMs: number): Promise<DebugState> {
  const deadline = Date.now() + timeoutMs
  let lastError = 'not ready'
  while (Date.now() < deadline) {
    if (dev?.exitCode !== null && dev?.exitCode !== undefined) {
      throw new Error(`dev process exited (${dev.exitCode})\n${dev.tailLog()}`)
    }
    try {
      return await getState()
    } catch (err) {
      lastError = (err as Error).message
      await delay(250)
    }
  }
  throw new Error(`debug API did not become ready in ${timeoutMs}ms: ${lastError}\n${dev?.tailLog() ?? ''}`)
}

async function waitForStateCondition(
  predicate: (state: DebugState) => boolean,
  timeoutMs: number
): Promise<DebugState | null> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const state = await getState()
    if (predicate(state)) return state
    await delay(500)
  }
  return null
}

async function waitForSegment(
  predicate: (segment: TranscriptSegment) => boolean,
  timeoutMs: number
): Promise<TranscriptSegment | null> {
  const state = await waitForStateCondition(
    (candidate) => candidate.segments.some(predicate),
    timeoutMs
  )
  return state?.segments.find(predicate) ?? null
}

async function postJson(path: string, body: unknown): Promise<void> {
  const response = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000)
  })
  if (!response.ok) throw new Error(`POST ${path} returned ${response.status}: ${await response.text()}`)
}

async function postPcm(path: string, pcm: Buffer): Promise<void> {
  const body = pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength) as ArrayBuffer
  const response = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body,
    signal: AbortSignal.timeout(30_000)
  })
  if (!response.ok) throw new Error(`POST ${path} returned ${response.status}: ${await response.text()}`)
}

function printResults(): void {
  console.log('\n=== E2E self-check results ===')
  const width = Math.max(...results.map((result) => result.check.length))
  for (const result of results) {
    console.log(`${result.check.padEnd(width)}  ${result.outcome}  ${result.detail}`)
  }
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function hasSpeechPcm(wav: Buffer): boolean {
  if (wav.byteLength < 44 + 8000) return false
  for (let offset = 44; offset + 1 < wav.byteLength; offset += 2) {
    if (Math.abs(wav.readInt16LE(offset)) > 500) return true
  }
  return false
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

void main()
  .catch((err) => {
    console.error(`[fatal] ${(err as Error).stack ?? (err as Error).message}`)
    if (results.length > 0) printResults()
    console.error(dev?.tailLog() ?? '')
    process.exitCode = 1
  })
  .finally(async () => {
    await dev?.stop()
  })
