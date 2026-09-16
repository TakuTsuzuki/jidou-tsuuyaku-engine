import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { decodeLsofFieldValue, isExactCredentialWorkerParent, parentExecutablePath } from '../src/main/credentialWorkerParent'

const APP = '/Applications/自動通訳くん.app/Contents/MacOS/自動通訳くん'

describe('S55-2 / AP-87 credential worker parent identity probe', () => {
  it('decodes the \\xNN escapes lsof emits for a non-ASCII app path under C locale', () => {
    const escaped = 'n/Applications/\\xe8\\x87\\xaa\\xe5\\x8b\\x95\\xe9\\x80\\x9a\\xe8\\xa8\\xb3\\xe3\\x81\\x8f\\xe3\\x82\\x93.app/Contents/MacOS/\\xe8\\x87\\xaa\\xe5\\x8b\\x95\\xe9\\x80\\x9a\\xe8\\xa8\\xb3\\xe3\\x81\\x8f\\xe3\\x82\\x93'
    expect(decodeLsofFieldValue(escaped.slice(1))).toBe(APP)
    expect(isExactCredentialWorkerParent(decodeLsofFieldValue(escaped.slice(1)), APP)).toBe(true)
  })

  it('keeps ASCII paths, backslashes and control escapes exact', () => {
    expect(decodeLsofFieldValue('/usr/local/bin/node')).toBe('/usr/local/bin/node')
    expect(decodeLsofFieldValue('/tmp/a\\\\b')).toBe('/tmp/a\\b')
    expect(decodeLsofFieldValue('/tmp/a\\tb')).toBe('/tmp/a\tb')
    expect(decodeLsofFieldValue('/tmp/a\\x')).toBe('/tmp/a\\x')
  })

  it('resolves the real parent executable without depending on the inherited locale', () => {
    // A child of this test process must see the test runner executable, in a Finder-like
    // environment (no LANG/LC_*) and in a UTF-8 shell alike.
    const probe = (env: NodeJS.ProcessEnv): string => {
      const result = spawnSync(process.execPath, ['-e', `
        const { execFileSync } = require('node:child_process')
        const out = execFileSync('/usr/sbin/lsof', ['-a','-p',String(process.ppid),'-d','txt','-Fn'], { encoding:'utf8', env:{ ...process.env, LC_ALL:'C', LANG:'C' } })
        process.stdout.write(out.split('\\n').find(l => l.startsWith('n')).slice(1))
      `], { env, encoding: 'utf8' })
      return decodeLsofFieldValue(result.stdout)
    }
    const own = process.execPath
    expect(isExactCredentialWorkerParent(probe({ PATH: process.env.PATH }), own)).toBe(true)
    expect(isExactCredentialWorkerParent(probe({ PATH: process.env.PATH, LANG: 'en_US.UTF-8' }), own)).toBe(true)
    expect(isExactCredentialWorkerParent(parentExecutablePath(process.pid), own)).toBe(true)
  })
})
