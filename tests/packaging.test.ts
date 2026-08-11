import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * S30-16(AP-17): 配布設定の実在検証。
 *
 * `npm test` も `typecheck` も `extraResources` を見ないため、削除した資産の設定が
 * 残っていても**パッケージビルドを実際に回すまで壊れていることが分からない**。
 * 実地(2026-08-11): Kokoro/llama.cpp を `src/` と `config.ts` から消したとき、
 * `package.json` と `scripts/download-models.sh` へ広げ忘れ、存在しない
 * `vendor/llama.cpp/build/bin` を同梱しようとする設定が残っていた。
 *
 * 「削除は6箇所(コード/package.json/シェル/.gitignore/CI/E2Eプロファイル)へ広げる」の
 * うち、機械で守れる部分をここで守る。
 */

const root = resolve(__dirname, '..')

interface ExtraResource {
  from: string
  to: string
  filter?: string[]
}

function extraResources(): ExtraResource[] {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
    build?: { extraResources?: ExtraResource[] }
  }
  return pkg.build?.extraResources ?? []
}

describe('S30-16 配布設定(extraResources)', () => {
  it('同梱対象のfromがすべて実在する(消した資産の設定が残らない)', () => {
    const missing = extraResources()
      .map((entry) => entry.from)
      .filter((from) => !existsSync(join(root, from)))
    expect(missing).toEqual([])
  })

  it('削除済みスタックのパスを同梱しない(Kokoro/llama.cppの残骸検出)', () => {
    const froms = extraResources().map((entry) => entry.from)
    for (const dead of ['llama', 'kokoro', 'onnxruntime']) {
      expect(froms.filter((from) => from.toLowerCase().includes(dead))).toEqual([])
    }
  })

  it('scriptsは実行時に要るものだけへ絞る(E2Eフィクスチャ343MBを配布物に入れない)', () => {
    const scripts = extraResources().find((entry) => entry.from === 'scripts')
    expect(scripts, 'scriptsの同梱設定が見つからない').toBeDefined()
    // filterが無い=丸ごと同梱。scripts/e2e(巨大な音声フィクスチャ)まで入ってしまう
    expect(scripts?.filter, 'scriptsはfilterで絞ること').toBeDefined()
    expect(scripts?.filter).toContain('*.swift') // mtime自動リビルドに必要
  })

  it('実行時に参照するヘルパーが同梱対象に含まれる(絞りすぎの検出)', () => {
    const scripts = extraResources().find((entry) => entry.from === 'scripts')
    const patterns = scripts?.filter ?? []
    // config.tsのhelperSrc・diarize.helper・PTTリスナーが参照する実体
    const required = [
      'stt-apple.swift',
      'translate-apple.swift',
      'tts-apple.swift',
      'llm-apple.swift',
      'audio-setup.swift',
      'fn-listener.swift',
      'speaker-embed-helper.cjs'
    ]
    for (const file of required) {
      expect(existsSync(join(root, 'scripts', file)), `${file} が存在しない`).toBe(true)
      const covered = patterns.some(
        (pattern) => pattern === file || (pattern === '*.swift' && file.endsWith('.swift'))
      )
      expect(covered, `${file} が同梱対象から漏れている`).toBe(true)
    }
  })

  it('whisperモデルは同梱する(自分chのSTTは常にwhisperを通る必須資産。T74)', () => {
    const froms = extraResources().map((entry) => entry.from)
    expect(froms).toContain('data/models')
  })
})
