import { lstatSync } from 'node:fs'
import { join } from 'node:path'

export function assertDeclaredPackagedExecutable(
  appPath: string,
  declared: unknown,
  expected: string
): string {
  if (typeof expected !== 'string' || expected.length === 0 || /[/\\]/u.test(expected)) {
    throw new Error('packaged executable producer authority is invalid')
  }
  if (declared !== expected || declared === '.' || declared === '..' || /[/\\]/u.test(String(declared))) {
    throw new Error('packaged Info.plist CFBundleExecutable differs from producer authority')
  }
  const executable = join(appPath, 'Contents/MacOS', expected)
  let info
  try {
    info = lstatSync(executable)
  } catch {
    throw new Error('packaged CFBundleExecutable is missing')
  }
  if (!info.isFile() || info.isSymbolicLink() || (info.mode & 0o111) === 0) {
    throw new Error('packaged CFBundleExecutable must be a physical executable file')
  }
  return executable
}
