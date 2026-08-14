import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import * as manager from '../src/main/helperProcesses'
import {
  HELPER_PROCESS_DECLARATIONS,
  createEmbedClient,
  createVoiceAgent,
  disposeAllHelperProcesses,
  getFmLane,
  getMtLane,
  getTtsLane,
  startSystemTapSession,
  stopTrackedSessions,
  trackedSessionKeys
} from '../src/main/helperProcesses'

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

  it('T71対象外・段階3対象は分類だけ宣言されている(hotkeys=single / minutesFile=instance / audioSetup=device-ops)', () => {
    const byModule = new Map(HELPER_PROCESS_DECLARATIONS.map((d) => [d.module, d]))
    expect(byModule.get('main/hotkeys.ts')?.ownership).toBe('single')
    expect(byModule.get('main/hotkeys.ts')?.exempt).toBeDefined()
    expect(byModule.get('main/minutesFile.ts')?.ownership).toBe('instance')
    expect(byModule.get('main/minutesFile.ts')?.exempt).toBeDefined()
    // audioSetupは段階3(S33-3)まで管轄外。ただし宣言には必ず含める(数え漏れ事故の再発防止)
    expect(byModule.get('main/audioSetup.ts')?.ownership).toBe('device-ops')
    expect(byModule.get('main/audioSetup.ts')?.exempt).toBeDefined()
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
    { pattern: /\bensureServer\(/, allowedIn: ['main/helperProcesses.ts', 'main/pipeline/stt/serverPool.ts'] },
    { pattern: /\bstartSystemTap\(/, allowedIn: ['main/helperProcesses.ts', 'main/pipeline/capture/systemTap.ts'] },
    { pattern: /\bnew VoiceAgent\(/, allowedIn: ['main/helperProcesses.ts', 'main/speak/voiceAgent.ts'] },
    { pattern: /\bnew EmbedClient\(/, allowedIn: ['main/helperProcesses.ts', 'main/pipeline/diarize/embedClient.ts'] }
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

describe('S33-2 セッション所有(区間終了=停止の追跡)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'helper-manager-'))
  // 生き続けるだけのフェイクtapヘルパー(SIGTERMで死ぬ)
  const fakeTap = join(dir, 'fake-audio-tap')
  writeFileSync(fakeTap, '#!/usr/bin/env node\nsetInterval(() => {}, 1000)\n')
  chmodSync(fakeTap, 0o755)

  afterAll(() => {
    stopTrackedSessions()
    rmSync(dir, { recursive: true, force: true })
  })

  it('systemTap: 取得で追跡され、stop()で追跡から外れる', () => {
    const handle = startSystemTapSession('listen', fakeTap, () => {}, () => {})
    expect(trackedSessionKeys()).toContain('systemTap:listen')
    handle.stop()
    expect(trackedSessionKeys()).not.toContain('systemTap:listen')
  })

  it('voiceAgent/embedClientも追跡され、stopTrackedSessionsが全停止する(will-quit安全網)', async () => {
    createVoiceAgent('live', { helperPath: '/nonexistent/audio-feed' })
    const client = createEmbedClient('diarize', {
      helper: '/nonexistent/helper.js',
      modelPath: '/nonexistent/model.onnx',
      timeoutMs: 100
    })
    expect(trackedSessionKeys()).toContain('voiceAgent:live')
    expect(trackedSessionKeys()).toContain('embedClient:diarize')
    stopTrackedSessions()
    expect(trackedSessionKeys()).toEqual([])
    // 停止済みembedClientはdisabled(embedはnullを返す=S?へのデグレード経路)
    expect(await client.embed(Buffer.alloc(3200))).toBeNull()
  })
})
