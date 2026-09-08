import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

describe.skipIf(process.platform !== 'darwin')('S60-5 hotkey preference claim and restore', () => {
  it('changes only exact conflicts, backs up before write, and preserves later edits on restore', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hotkey-claim-'))
    const bin = join(dir, 'helper'); const journal = join(dir, 'backup.json')
    const suffix = `.jido-test-${process.pid}`
    const symbolic = `com.apple.symbolichotkeys${suffix}`
    const third = `org.example.shortcuts${suffix}`
    const hit = `com.apple.HIToolbox${suffix}`
    const run = (args: string[]) => JSON.parse(execFileSync(bin, args, { encoding: 'utf8' }))
    const read = (domain: string, key: string) => execFileSync('/usr/bin/defaults', ['read', domain, key], { encoding: 'utf8' }).trim()
    try {
      execFileSync('/usr/bin/swiftc', ['scripts/fn-listener.swift', '-o', bin])
      execFileSync('/usr/bin/defaults', ['write', hit, 'AppleFnUsageType', '-int', '2'])
      execFileSync('/usr/bin/defaults', ['import', symbolic, '-'], { input: `<?xml version="1.0"?><plist version="1.0"><dict><key>AppleSymbolicHotKeys</key><dict>${[61,64].map(id => `<key>${id}</key><dict><key>enabled</key><true/><key>value</key><dict><key>type</key><string>standard</string><key>parameters</key><array><integer>32</integer><integer>49</integer><integer>${id === 61 ? 786432 : 1048576}</integer></array></dict></dict>`).join('')}</dict></dict></plist>` })
      expect(() => run(['--claim-hotkeys', 'fn', join(dir, 'missing', 'backup.json'), suffix])).toThrow()
      expect(read(hit, 'AppleFnUsageType')).toBe('2')
      expect(() => run(['--claim-hotkeys', 'invalid', journal, suffix])).toThrow()
      writeFileSync(join(dir, 'aqua-settings.json'), JSON.stringify({ version: 87, theme: 'preserve', hotkeys: [{keys: 'Fn', action: 'activate'}, {keys: 'Meta+KeyV', action: 'paste'}] }))
      execFileSync('/usr/bin/defaults', ['write', third, 'KeyboardShortcuts_toggle' , '-string', '{"carbonKeyCode":49,"carbonModifiers":2048}'])
      execFileSync('/usr/bin/defaults', ['write', third, 'KeyboardShortcuts_other', '-string', '{"carbonKeyCode":49,"carbonModifiers":256}'])
      execFileSync('/usr/bin/defaults', ['write', third, 'KeyboardShortcuts_unknown', '-string', '{"changedSchema":true}'])
      const scan = run(['--scan-hotkeys', 'fn', journal, suffix])
      expect(scan).toMatchObject({ changed: 0, planned: 4 })
      expect(scan.apps).toContainEqual(expect.objectContaining({ bundleId: third, matches: 1, unrecognized: 1 }))
      expect(read(hit, 'AppleFnUsageType')).toBe('2')
      expect(run(['--claim-hotkeys', 'fn', journal, suffix]).changed).toBe(4)
      expect(JSON.parse(readFileSync(join(dir, 'aqua-settings.json'), 'utf8'))).toMatchObject({ theme: 'preserve', hotkeys: [{ keys: '', action: 'activate' }, { keys: 'Meta+KeyV', action: 'paste' }] })
      expect(read(third, 'KeyboardShortcuts_toggle')).toBe('0')
      expect(read(third, 'KeyboardShortcuts_other')).toContain('256')
      expect(read(hit, 'AppleFnUsageType')).toBe('0')
      const backup = JSON.parse(readFileSync(journal, 'utf8'))
      expect(backup).toHaveLength(4)
      expect(run(['--claim-hotkeys', 'fn', journal, suffix]).changed).toBe(0)
      // A later user edit must not be overwritten by restoration.
      execFileSync('/usr/bin/defaults', ['write', hit, 'AppleFnUsageType', '-int', '3'])
      expect(run(['--restore-hotkeys', journal, suffix])).toMatchObject({ changed: 3, skipped: 1 })
      expect(read(hit, 'AppleFnUsageType')).toBe('3')
      const restored = read(symbolic, 'AppleSymbolicHotKeys')
      expect(restored).toContain('64')
      expect(restored.match(/enabled = 1/g)).toHaveLength(2)
    } finally {
      for (const domain of [symbolic, hit, third]) { try { execFileSync('/usr/bin/defaults', ['delete', domain], { stdio: 'ignore' }) } catch {} }
      rmSync(dir, { recursive: true, force: true })
    }
  }, 30_000)
})
