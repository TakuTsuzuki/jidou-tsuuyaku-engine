import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as manager from '../src/main/helperProcesses'
import {
  HELPER_PROCESS_DECLARATIONS,
  acquireDeviceOps,
  createAcousticEchoSession,
  createEmbedClient,
  createMicFeed,
  createVoiceAgent,
  disposeAllHelperProcesses,
  getFmLane,
  getMtLane,
  getTtsLane,
  restoreDefaultInput,
  startSystemTapSession,
  stopTrackedSessions,
  trackedSessionKeys
} from '../src/main/helperProcesses'
import { interpreterOff, interpreterOn, resetAudioSetupMock } from './helpers/audioSetupMock'

// S33-3: デバイス操作(CORE-3実行系)はCoreAudioを触るため、テストではモックへ差し替える
vi.mock('../src/main/audioSetup', () => import('./helpers/audioSetupMock'))

/**
 * S33-2: 外部プロセス生成の単一マネージャ(T71段階2)。
 *
 * 1) 完全性の機械検証 — `node:child_process` をimportするsrc配下の全ファイルが
 *    宣言表に登録済み(managed)か、理由つきexemptであることをファイルシステム走査で
 *    検証する。「grepの数え漏れ」(audioSetupがspawn/execFileのgrepに掛からなかった件、
 *    PRINCIPLES CORE-1)をクラスとして再発不能にする。
 * 2) 取得APIの迂回禁止 — レーン/セッション所有のヘルパーを、マネージャを通さず
 *    直接生成するコードがsrc配下に存在しないことを検証する。
 * 3) 集約は「共用」ではない(CORE-1) — レーンが違えば別インスタンス=別プロセス。
 */

const SRC_ROOT = join(__dirname, '../src')

/** src配下の全 .ts/.tsx を再帰列挙(src/からの相対パス) */
function listSourceFiles(dir = SRC_ROOT): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...listSourceFiles(path))
    else if (/\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      out.push(relative(SRC_ROOT, path))
    }
  }
  return out.sort()
}

const CHILD_PROCESS_IMPORT = /from\s+['"](node:)?child_process['"]|require\(\s*['"](node:)?child_process['"]\s*\)/

describe('S33-2 宣言表の完全性(child_process import元の機械検証)', () => {
  it('node:child_processをimportする全ファイルが宣言表に載っている(漏れ=新規ヘルパーの未申告)', () => {
    const importers = listSourceFiles().filter((file) =>
      CHILD_PROCESS_IMPORT.test(readFileSync(join(SRC_ROOT, file), 'utf8'))
    )
    const declared = HELPER_PROCESS_DECLARATIONS.map((d) => d.module).sort()
    expect(importers).toEqual(declared)
  })

  it('宣言表の全行が実在ファイルで、実際にchild_processをimportしている(空宣言・残骸の防止)', () => {
    for (const decl of HELPER_PROCESS_DECLARATIONS) {
      const content = readFileSync(join(SRC_ROOT, decl.module), 'utf8')
      expect(CHILD_PROCESS_IMPORT.test(content), `${decl.module} はchild_processをimportしていない`).toBe(true)
    }
  })

  it('managed宣言は取得APIが実在し、exempt宣言は理由を持つ(どちらでもない宣言を許さない)', () => {
    for (const decl of HELPER_PROCESS_DECLARATIONS) {
      if (decl.exempt) {
        expect(decl.exempt.reason.length, `${decl.module} のexempt理由が空`).toBeGreaterThan(0)
        expect(decl.acquisition, `${decl.module} はexemptなのに取得APIを宣言している`).toBeUndefined()
      } else {
        expect(decl.acquisition, `${decl.module} はmanagedなのに取得APIが未宣言`).toBeDefined()
        const api = (manager as Record<string, unknown>)[decl.acquisition as string]
        expect(typeof api, `${decl.module} の取得API ${decl.acquisition} がexportされていない`).toBe('function')
      }
    }
  })

  it('共有宣言(S33-1)はreasonとguardedByを必ず持つ', () => {
    const shared = HELPER_PROCESS_DECLARATIONS.filter((d) => d.shared)
    // 現状の共有は1件だけ: 逐次通訳STTとwhisper:8179(serverPool)
    expect(shared.map((d) => d.module)).toEqual(['main/pipeline/stt/serverPool.ts'])
    for (const decl of shared) {
      expect(decl.shared?.shared).toBe(true)
      expect(decl.shared?.reason.length).toBeGreaterThan(0)
      expect(decl.shared?.guardedBy.length).toBeGreaterThan(0)
    }
  })

  it('T71対象外は分類だけ宣言されている(hotkeys=single / minutesFile=instance)', () => {
    const byModule = new Map(HELPER_PROCESS_DECLARATIONS.map((d) => [d.module, d]))
    expect(byModule.get('main/hotkeys.ts')?.ownership).toBe('single')
    expect(byModule.get('main/hotkeys.ts')?.exempt).toBeDefined()
    expect(byModule.get('main/minutesFile.ts')?.ownership).toBe('instance')
    expect(byModule.get('main/minutesFile.ts')?.exempt).toBeDefined()
  })

  it('S33-3: audioSetup(デバイス操作)はmanaged宣言=取得APIあり(段階2のexemptから昇格)', () => {
    const byModule = new Map(HELPER_PROCESS_DECLARATIONS.map((d) => [d.module, d]))
    expect(byModule.get('main/audioSetup.ts')?.ownership).toBe('device-ops')
    expect(byModule.get('main/audioSetup.ts')?.exempt).toBeUndefined()
    expect(byModule.get('main/audioSetup.ts')?.acquisition).toBe('acquireDeviceOps')
  })
})

/**
 * 取得APIの迂回禁止: マネージャ管轄ヘルパーの生成関数・コンストラクタを
 * 定義モジュール自身とマネージャ以外から呼ぶコードを機械検出する。
 * (S30-15の「型で相乗り不可能」を「走査で迂回不可能」まで広げる)
 */
describe('S33-2 取得APIの迂回禁止(直接生成の機械検出)', () => {
  const bypassRules: Array<{ pattern: RegExp; allowedIn: string[] }> = [
    { pattern: /\bgetAppleFmClient\(/, allowedIn: ['main/helperProcesses.ts', 'main/pipeline/appleFm.ts'] },
    { pattern: /\bnew AppleTranslator\(/, allowedIn: ['main/helperProcesses.ts', 'main/pipeline/translate/appleMt.ts'] },
    { pattern: /\bnew AppleTts\(/, allowedIn: ['main/helperProcesses.ts', 'main/pipeline/tts/appleTts.ts'] },
    { pattern: /\bnew AppleSpeechStt\(/, allowedIn: ['main/helperProcesses.ts', 'main/pipeline/stt/appleSpeech.ts'] },
    { pattern: /\bensureServer\(/, allowedIn: ['main/helperProcesses.ts', 'main/pipeline/stt/serverPool.ts'] },
    { pattern: /\bstartSystemTap\(/, allowedIn: ['main/helperProcesses.ts', 'main/pipeline/capture/systemTap.ts'] },
    { pattern: /\bnew VoiceAgent\(/, allowedIn: ['main/helperProcesses.ts', 'main/speak/voiceAgent.ts'] },
    { pattern: /\bnew MicFeed\(/, allowedIn: ['main/helperProcesses.ts', 'main/audio/micFeed.ts'] },
    { pattern: /\bnew AcousticEchoSession\(/, allowedIn: ['main/helperProcesses.ts', 'main/audio/acousticEcho.ts'] },
    { pattern: /\bnew EmbedClient\(/, allowedIn: ['main/helperProcesses.ts', 'main/pipeline/diarize/embedClient.ts'] },
    // --- S33-3: デバイス操作(CORE-3実行系)の迂回禁止 ---
    // audioSetupのimport(値・型・動的いずれも)はマネージャだけに許す。
    // AudioRouteManager(audioRoute.ts)もopsを実行権(acquireDeviceOps)経由で受け取る
    {
      pattern: /from\s+['"][^'"]*audioSetup['"]|import\(\s*['"][^'"]*audioSetup['"]\s*\)|require\(\s*['"][^'"]*audioSetup['"]\s*\)/,
      allowedIn: ['main/helperProcesses.ts']
    },
    // 既定入力の切替関数はマネージャと定義モジュール以外から呼べない
    { pattern: /\binterpreterOn\(|\binterpreterOff\(/, allowedIn: ['main/helperProcesses.ts', 'main/audioSetup.ts'] },
    // CoreAudioヘルパーの切替コマンド文字列は実行系にのみ存在する
    { pattern: /['"]set-default-input['"]/, allowedIn: ['main/audioSetup.ts'] }
  ]

  it.each(bypassRules)('$pattern はマネージャと定義モジュール以外に現れない', ({ pattern, allowedIn }) => {
    const offenders = listSourceFiles().filter(
      (file) => !allowedIn.includes(file) && pattern.test(readFileSync(join(SRC_ROOT, file), 'utf8'))
    )
    expect(offenders, `マネージャを迂回した直接生成: ${offenders.join(', ')}`).toEqual([])
  })
})

describe('S33-2 レーン登録簿(集約しても共用しない=CORE-1)', () => {
  afterAll(() => disposeAllHelperProcesses())

  it('FM: レーンが違えば別インスタンス、同一レーンは使い回し(S30-15登録簿への委譲)', () => {
    expect(getFmLane('minutes')).toBe(getFmLane('minutes'))
    expect(getFmLane('minutes')).not.toBe(getFmLane('distill'))
    expect(getFmLane('minutes').lane).toBe('minutes')
  })

  it('翻訳: listenレーンとspeakレーンは別インスタンス=別プロセス', () => {
    expect(getMtLane('listen')).toBe(getMtLane('listen'))
    expect(getMtLane('listen')).not.toBe(getMtLane('speak'))
    // S45-1: 自分ch字幕は相手chと別レーン(同時発話で先着順に直列化させない=CORE-1)
    expect(getMtLane('listen-me')).not.toBe(getMtLane('listen'))
    expect(getMtLane('listen-me')).toBe(getMtLane('listen-me'))
    expect(getMtLane('minutes')).toBe(getMtLane('minutes'))
    for (const lane of ['listen', 'listen-me', 'speak'] as const) {
      expect(getMtLane('minutes')).not.toBe(getMtLane(lane))
    }
    expect(getMtLane('minutes').isRunning()).toBe(false)
    expect(getMtLane('listen').name).toContain('[listen]')
    // 取得時点ではプロセスを起こさない(使わないレーンは無コスト)
    expect(getMtLane('listen').isRunning()).toBe(false)
  })

  it('TTS: speakレーンとliveレーンは別インスタンス=別プロセス', () => {
    expect(getTtsLane('speak')).toBe(getTtsLane('speak'))
    expect(getTtsLane('speak')).not.toBe(getTtsLane('live'))
    expect(getTtsLane('speak').isRunning()).toBe(false)
  })

  it('disposeAllHelperProcessesは登録簿を空にする(次の取得は新インスタンス)', () => {
    const before = getMtLane('listen')
    const beforeTts = getTtsLane('speak')
    disposeAllHelperProcesses()
    expect(getMtLane('listen')).not.toBe(before)
    expect(getTtsLane('speak')).not.toBe(beforeTts)
  })
})

/**
 * S33-3: デバイス操作の実行権(CORE-3実行系の管轄化)。
 * - 実行権はアプリ内で同時に1系統だけ(型=DeviceOpsOwnerの唯一の要素 / 実行時=二重取得throw)
 * - AudioRouteManager(S6-8 v4/v5)の意味論は変えない: 実行権=「所有」、直列キュー=「使い方」
 * - will-quitの復元(off)はdisposeAllHelperProcessesと独立に必ず走る(CORE-3「idleで必ず復元」)
 */
describe('S33-3 デバイス操作の実行権(単一取得+will-quit独立)', () => {
  beforeEach(() => resetAudioSetupMock())

  it('実行権は同時に1系統だけ: 保持中の二重取得は実行時に拒否される', () => {
    const ops = acquireDeviceOps('audio-route')
    try {
      expect(() => acquireDeviceOps('audio-route')).toThrow(/取得済み/)
    } finally {
      ops.release()
    }
    // 返上後は再取得できる(実行権の移譲。プロダクションでは返上しない=アプリと同寿命)
    const again = acquireDeviceOps('audio-route')
    again.release()
  })

  it('実行権のon/off/isVmicNowはaudioSetup(CORE-3実行系)へ委譲される', async () => {
    const ops = acquireDeviceOps('audio-route')
    try {
      const r = await ops.on()
      expect(r.ok).toBe(true)
      expect(interpreterOn).toHaveBeenCalledTimes(1)
      expect(await ops.isVmicNow()).toBe(true) // 切替後: 既定入力=仮想マイク
      await ops.off()
      expect(interpreterOff).toHaveBeenCalledTimes(1)
      expect(await ops.isVmicNow()).toBe(false) // 復元後: 既定入力=実マイク
    } finally {
      ops.release()
    }
  })

  it('返上済みハンドルはデバイス操作できない(実行権の失効)', async () => {
    const ops = acquireDeviceOps('audio-route')
    ops.release()
    await expect(ops.off()).rejects.toThrow(/返上/)
    expect(interpreterOff).not.toHaveBeenCalled()
  })

  it('will-quit独立性: disposeAllHelperProcesses/stopTrackedSessionsの後も復元(off)は実行できる', async () => {
    const ops = acquireDeviceOps('audio-route')
    try {
      // will-quit冒頭の全停止(登録簿系+セッション系)が実行権を巻き込んではならない。
      // 巻き込むと「通訳モード中に⌘Q→既定入力が仮想マイクに固着」(AP-13の再来)になる
      disposeAllHelperProcesses()
      await stopTrackedSessions()
      await ops.off()
      expect(interpreterOff).toHaveBeenCalledTimes(1)
    } finally {
      ops.release()
    }
  })

  it('復元専用の安全網(restoreDefaultInput)は実行権と独立にoffだけを実行する', async () => {
    // 保持者がいない状態でも復元できる(起動時S6-11 / will-quitでspeak未生成の異常系)
    await restoreDefaultInput('startup-recovery')
    expect(interpreterOff).toHaveBeenCalledTimes(1)
    expect(interpreterOn).not.toHaveBeenCalled()
    // 保持者がいても復元は妨げられない(復元最優先=CORE-3)
    const ops = acquireDeviceOps('audio-route')
    try {
      await restoreDefaultInput('will-quit-fallback')
      expect(interpreterOff).toHaveBeenCalledTimes(2)
    } finally {
      ops.release()
    }
  })
})

describe('S33-2 セッション所有(区間終了=停止の追跡)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'helper-manager-'))
  // 生き続けるだけのフェイクtapヘルパー(SIGTERMで死ぬ)
  const fakeTap = join(dir, 'fake-audio-tap')
  writeFileSync(fakeTap, '#!/usr/bin/env node\nsetInterval(() => {}, 1000)\n')
  chmodSync(fakeTap, 0o755)

  afterAll(async () => {
    await stopTrackedSessions()
    rmSync(dir, { recursive: true, force: true })
  })

  it('systemTap: 取得で追跡され、stop()で追跡から外れる', () => {
    const handle = startSystemTapSession('listen', fakeTap, () => {}, () => {})
    expect(trackedSessionKeys()).toContain('systemTap:listen')
    handle.stop()
    expect(trackedSessionKeys()).not.toContain('systemTap:listen')
  })

  it('tracks the observation child without changing one-shot route checks', async () => {
    resetAudioSetupMock()
    const reader = manager.createAudioDeviceStatusReader('mic')
    const stop = vi.spyOn(reader, 'stop')
    expect((await reader.read()).defaultInput).toBe('mic')
    expect(trackedSessionKeys()).toContain('audioStatus:mic')
    await stopTrackedSessions()
    expect(stop).toHaveBeenCalledOnce()
    expect((await manager.audioDeviceStatus()).defaultInput).toBe('mic')
  })

  it('voiceAgent/micFeed/AEC/embedClientも追跡され、stopTrackedSessionsが全停止する(will-quit安全網)', async () => {
    createVoiceAgent('live', { helperPath: '/nonexistent/audio-feed' })
    // S33-4a: マイク取込セッション(mic)と自己診断(self-test)は別キーで追跡される
    createMicFeed('mic', { helperPath: '/nonexistent/audio-feed', onFrame: () => {} })
    createMicFeed('self-test', { helperPath: '/nonexistent/audio-feed', onFrame: () => {} })
    createAcousticEchoSession('listen', { helperPath: '/nonexistent/audio-aec', onFrame: () => {} })
    const client = createEmbedClient('diarize', {
      helper: '/nonexistent/helper.js',
      modelPath: '/nonexistent/model.onnx',
      timeoutMs: 100
    })
    expect(trackedSessionKeys()).toContain('voiceAgent:live')
    expect(trackedSessionKeys()).toContain('micFeed:mic')
    expect(trackedSessionKeys()).toContain('micFeed:self-test')
    expect(trackedSessionKeys()).toContain('acousticEcho:listen')
    expect(trackedSessionKeys()).toContain('embedClient:diarize')
    await stopTrackedSessions()
    expect(trackedSessionKeys()).toEqual([])
    // 停止済みembedClientはdisabled(embedはnullを返す=S?へのデグレード経路)
    expect(await client.embed(Buffer.alloc(3200))).toBeNull()
  })
})
