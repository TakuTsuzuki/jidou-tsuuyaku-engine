import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'

import { assertDeclaredPackagedExecutable } from '../scripts/e2e/packaged-executable'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function fixture(): { app: string; executable: string } {
  const root = mkdtempSync(join(tmpdir(), 'jido-packaged-executable-'))
  roots.push(root)
  const app = join(root, 'Renamed-Outer.app')
  const executable = join(app, 'Contents/MacOS/自動通訳くん')
  mkdirSync(join(app, 'Contents/MacOS'), { recursive: true })
  writeFileSync(executable, 'fixture')
  chmodSync(executable, 0o755)
  return { app, executable }
}

describe('packaged CFBundleExecutable admission', () => {
  it('binds the producer-owned executable independently of the outer app name', () => {
    const { app, executable } = fixture()
    expect(assertDeclaredPackagedExecutable(app, '自動通訳くん', '自動通訳くん')).toBe(executable)
  })

  it.each(['.', '..', '別の実行ファイル', 'nested/path'])('rejects a non-authoritative declaration: %s', (declared) => {
    const { app } = fixture()
    expect(() => assertDeclaredPackagedExecutable(app, declared, '自動通訳くん')).toThrow(/producer authority/)
  })

  it('rejects directory, symlink, and non-executable physical targets', () => {
    const directoryFixture = fixture()
    rmSync(directoryFixture.executable)
    mkdirSync(directoryFixture.executable)
    expect(() => assertDeclaredPackagedExecutable(directoryFixture.app, '自動通訳くん', '自動通訳くん')).toThrow(/physical executable/)

    const symlinkFixture = fixture()
    rmSync(symlinkFixture.executable)
    writeFileSync(join(symlinkFixture.app, 'Contents/MacOS/target'), 'fixture')
    symlinkSync('target', symlinkFixture.executable)
    expect(() => assertDeclaredPackagedExecutable(symlinkFixture.app, '自動通訳くん', '自動通訳くん')).toThrow(/physical executable/)

    const modeFixture = fixture()
    chmodSync(modeFixture.executable, 0o644)
    expect(() => assertDeclaredPackagedExecutable(modeFixture.app, '自動通訳くん', '自動通訳くん')).toThrow(/physical executable/)
  })
})
