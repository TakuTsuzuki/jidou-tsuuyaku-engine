import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'

/**
 * S55-2/AP-87: credential workerのexact parent executable identity probe。
 * `lsof -F` はlocaleで非表示扱いになるbyteを `\xNN` に逃がす。Finder/LaunchServices起動の
 * appにはLANGが無い(=C locale)ため、日本語のapp pathは全て逃がされ、文字列比較が必ず失敗
 * していた。localeを固定(`LC_ALL=C`)して逃がし方を決定的にし、こちらで復号する。
 */
export function decodeLsofFieldValue(field: string): string {
  const bytes: number[] = []
  for (let i = 0; i < field.length; i += 1) {
    const ch = field[i]
    if (ch !== '\\') {
      bytes.push(...Buffer.from(ch, 'utf8'))
      continue
    }
    const next = field[i + 1]
    if (next === 'x' && /^[0-9a-fA-F]{2}$/.test(field.slice(i + 2, i + 4))) {
      bytes.push(Number.parseInt(field.slice(i + 2, i + 4), 16))
      i += 3
      continue
    }
    const control: Record<string, number> = { b: 0x08, f: 0x0c, n: 0x0a, r: 0x0d, t: 0x09, '\\': 0x5c }
    if (next !== undefined && next in control) {
      bytes.push(control[next])
      i += 1
      continue
    }
    bytes.push(0x5c)
  }
  return Buffer.from(bytes).toString('utf8')
}

export function parentExecutablePath(parentPid = process.ppid): string {
  const output = execFileSync('/usr/sbin/lsof', [
    '-a', '-p', String(parentPid), '-d', 'txt', '-Fn'
  ], {
    encoding: 'utf8',
    maxBuffer: 32_768,
    // Force one escaping rule regardless of how the app was launched (Finder has no LANG).
    env: { ...process.env, LC_ALL: 'C', LANG: 'C' }
  })
  const paths = output.split('\n').filter((line) => line.startsWith('n')).map((line) => decodeLsofFieldValue(line.slice(1)))
  return paths[0] ?? ''
}

export function isExactCredentialWorkerParent(parentExecutable: string, ownExecutable: string): boolean {
  if (!parentExecutable || !ownExecutable) return false
  try {
    return realpathSync(parentExecutable) === realpathSync(ownExecutable)
  } catch {
    return parentExecutable === ownExecutable
  }
}
