import { createHash } from 'node:crypto'
import {
  mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { packagedRuntimeSemantics, swiftHelperNeedsBuild } from '../src/main/swiftHelper'

const sha256 = (bytes: Buffer | string): string =>
  createHash('sha256').update(bytes).digest('hex')

function treeSnapshot(root: string): string {
  const rows: string[] = []
  const walk = (directory: string): void => {
    for (const name of readdirSync(directory).sort()) {
      const path = join(directory, name)
      try {
        const bytes = readFileSync(path)
        rows.push(`${relative(root, path)}\0${sha256(bytes)}`)
      } catch {
        rows.push(`${relative(root, path)}/`)
        walk(path)
      }
    }
  }
  walk(root)
  return sha256(rows.join('\n'))
}

function fixture(root: string, artifactId: string): { source: string; binary: string; manifest: string } {
  const source = join(root, 'scripts', `${artifactId}.swift`)
  const binary = join(root, 'vendor/bin', artifactId)
  const manifest = `${binary}.build.json`
  mkdirSync(join(root, 'scripts'), { recursive: true })
  mkdirSync(join(root, 'vendor/bin'), { recursive: true })
  const sourceBytes = Buffer.from(`// ${artifactId} exact source\n`)
  const sourceSha256 = sha256(sourceBytes)
  const behaviorMarkers = [`behavior:${artifactId}`]
  const binaryBytes = Buffer.from(`fake-executable-${artifactId}\0${sourceSha256}\0${behaviorMarkers[0]}`)
  writeFileSync(source, sourceBytes)
  writeFileSync(binary, binaryBytes, { mode: 0o755 })
  writeFileSync(manifest, `${JSON.stringify({
    schemaVersion: 2,
    artifactId,
    sourcePath: `scripts/${artifactId}.swift`,
    sourceSha256,
    sourceShaEmbedded: true,
    binaryPath: `vendor/bin/${artifactId}`,
    binarySha256: sha256(binaryBytes),
    behaviorMarkers
  })}\n`)
  return { source, binary, manifest }
}

describe('S53 packaged Swift helper lineage gate', () => {
  it('Electron hostがdevでもtarget moduleがapp.asarならpackaged意味論にする', () => {
    expect(packagedRuntimeSemantics(false, '/App.app/Contents/Resources/app.asar/out/main')).toBe(true)
    expect(packagedRuntimeSemantics(false, '/repo/out/main')).toBe(false)
  })

  it('exact manifest/source/binaryは読み取りだけで合格しdirectory treeを変えない', () => {
    const root = mkdtempSync(join(tmpdir(), 'jido-packaged-helper-exact-'))
    try {
      const paths = fixture(root, 'llm-apple')
      const before = treeSnapshot(root)
      expect(swiftHelperNeedsBuild({
        helperBin: paths.binary,
        helperSrc: paths.source,
        label: 'llm-apple',
        isPackaged: true
      })).toBe(false)
      expect(treeSnapshot(root)).toBe(before)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('missing manifestはfail-closeし、バイナリやsourceを生成しない', () => {
    const root = mkdtempSync(join(tmpdir(), 'jido-packaged-helper-missing-'))
    try {
      const paths = fixture(root, 'audio-setup')
      unlinkSync(paths.manifest)
      const before = treeSnapshot(root)
      expect(() => swiftHelperNeedsBuild({
        helperBin: paths.binary,
        helperSrc: paths.source,
        label: 'audio-setup',
        isPackaged: true
      })).toThrow(/packaged audio-setup lineage.*manifest/i)
      expect(treeSnapshot(root)).toBe(before)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('source SHA driftはfail-closeしdirectory treeを変えない', () => {
    const root = mkdtempSync(join(tmpdir(), 'jido-packaged-helper-source-'))
    try {
      const paths = fixture(root, 'translate-apple')
      writeFileSync(paths.source, Buffer.from('source-drift'))
      const before = treeSnapshot(root)
      expect(() => swiftHelperNeedsBuild({
        helperBin: paths.binary,
        helperSrc: paths.source,
        label: 'translate-apple',
        isPackaged: true
      })).toThrow(/packaged translate-apple lineage.*source SHA-256 mismatch/i)
      expect(treeSnapshot(root)).toBe(before)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('Developer ID署名相当のbinary byte追記後もraw pre-sign SHAを再要求せず合格する', () => {
    const root = mkdtempSync(join(tmpdir(), 'jido-packaged-helper-signed-'))
    try {
      const paths = fixture(root, 'tts-apple')
      const unsigned = readFileSync(paths.binary)
      // codesignはMach-Oに署名ブロブを追加/更新する。manifest.binarySha256はpre-signのまま。
      writeFileSync(paths.binary, Buffer.concat([unsigned, Buffer.from('\0developer-id-signature-bytes')]), {
        mode: 0o755
      })
      const before = treeSnapshot(root)
      expect(swiftHelperNeedsBuild({
        helperBin: paths.binary,
        helperSrc: paths.source,
        label: 'tts-apple',
        isPackaged: true
      })).toBe(false)
      expect(treeSnapshot(root)).toBe(before)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('binaryから埋込source SHAが失われたらfail-closeする', () => {
    const root = mkdtempSync(join(tmpdir(), 'jido-packaged-helper-unbound-'))
    try {
      const paths = fixture(root, 'fn-listener')
      writeFileSync(paths.binary, Buffer.from('signed-but-unbound\0behavior:fn-listener'), { mode: 0o755 })
      expect(() => swiftHelperNeedsBuild({
        helperBin: paths.binary,
        helperSrc: paths.source,
        label: 'fn-listener',
        isPackaged: true
      })).toThrow(/binary lacks embedded source SHA-256/i)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
