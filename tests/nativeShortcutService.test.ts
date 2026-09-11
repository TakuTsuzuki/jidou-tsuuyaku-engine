import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

describe.skipIf(process.platform !== 'darwin')('S60 native shortcut input owner', () => {
  let dir: string
  let bin: string
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'native-shortcut-'))
    bin = join(dir, 'helper')
    execFileSync('/usr/bin/swiftc', ['-module-cache-path', join(dir, 'modules'), 'scripts/fn-listener.swift', '-o', bin])
  }, 30_000)
  afterAll(() => { if (dir) rmSync(dir, { recursive: true, force: true }) })

  it('rejects invalid RPC and shuts down without starting input monitoring', () => {
    const requests = [
      '{',
      { id: true, op: 'shutdown' },
      { id: 2, op: 'register', bindingId: 'x', keyCode: -1, modifiers: 256 },
      { id: 3, op: 'register', bindingId: 'x', keyCode: 49, modifiers: 1 },
      { id: 4, op: 'register', bindingId: 'x', keyCode: 49.5, modifiers: 256 },
      { id: 5, op: 'unregister', bindingId: 'missing', unexpected: true },
      { id: 8, op: 'register', bindingId: 'x', keyCode: 49, modifiers: 0 },
      { id: 9, op: 'register', bindingId: 'x', keyCode: 49, modifiers: 512 },
      { id: 6, op: 'monitor-modifiers', enabled: false },
      { id: 7, op: 'shutdown' }
    ]
    const output = execFileSync(bin, ['--shortcut-service'], {
      input: requests.map((value) => typeof value === 'string' ? value : JSON.stringify(value)).join('\n') + '\n',
      encoding: 'utf8', timeout: 5_000
    }).trim().split('\n').map((line) => JSON.parse(line))
    expect(output.filter((value) => value.ok === false)).toHaveLength(8)
    expect(output).toContainEqual({ id: 6, ok: true })
    expect(output).toContainEqual({ id: 7, ok: true })
    expect(output.some((value) => value.event === 'reset')).toBe(true)
    expect(output.every((value) => value.event !== 'key' && value.event !== 'modifier')).toBe(true)
  })

  it('synthetic Swift state rejects repeat, mixed modifiers, reverse-order combos and stale releases', () => {
    const source = readFileSync('scripts/fn-listener.swift', 'utf8')
    const section = source.split('// SHORTCUT_SERVICE_BEGIN')[1]?.split('// SHORTCUT_SERVICE_END')[0] ?? ''
    const harness = join(dir, 'state.swift')
    const stateBin = join(dir, 'state')
    writeFileSync(harness, `import Cocoa\nimport Carbon\n${section}\n
var state = ShortcutInputState()
var events: [[String: Any]] = []
events += state.hotkey("normal", down: true)
events += state.hotkey("normal", down: true)
events += state.hotkey("normal", down: false)
events += state.hotkey("normal", down: false)
events += state.flagsChanged(code: 63, flags: 0x800000)
events += state.flagsChanged(code: 56, flags: 0x820002)
events += state.flagsChanged(code: 56, flags: 0x800000)
events += state.flagsChanged(code: 63, flags: 0)
events += state.flagsChanged(code: 54, flags: 0x100018)
events += state.flagsChanged(code: 54, flags: 0x100008)
events += state.key(code: 0, down: true)
events += state.flagsChanged(code: 61, flags: 0x80040)
events += state.key(code: 0, down: false)
events += state.flagsChanged(code: 61, flags: 0)
events += state.flagsChanged(code: 62, flags: 0x42000)
events += state.resetModifiers()
events += state.flagsChanged(code: 62, flags: 0)
events += state.hotkey("held", down: true)
events += state.resetModifiers()
events += state.hotkey("held", down: true)
events += state.hotkey("held", down: false)
state.seedHeldKeys([0])
events += state.flagsChanged(code: 63, flags: 0x800000)
print(String(data: try JSONSerialization.data(withJSONObject: events), encoding: .utf8)!)
`)
    execFileSync('/usr/bin/swiftc', ['-module-cache-path', join(dir, 'modules'), harness, '-o', stateBin])
    const events = JSON.parse(execFileSync(stateBin, { encoding: 'utf8' }))
    expect(events).toEqual([
      { event: 'key', bindingId: 'normal', phase: 'down' },
      { event: 'key', bindingId: 'normal', phase: 'up' },
      { event: 'modifier', key: 'fn', phase: 'down' },
      { event: 'modifier', key: 'fn', phase: 'combo' },
      { event: 'modifier', key: 'fn', phase: 'up' },
      { event: 'modifier', key: 'rcmd', phase: 'down' },
      { event: 'modifier', key: 'rcmd', phase: 'combo' },
      { event: 'modifier', key: 'rcmd', phase: 'up' },
      { event: 'modifier', key: 'ropt', phase: 'down' },
      { event: 'modifier', key: 'ropt', phase: 'combo' },
      { event: 'modifier', key: 'ropt', phase: 'up' },
      { event: 'modifier', key: 'rctrl', phase: 'down' },
      { event: 'reset' },
      { event: 'key', bindingId: 'held', phase: 'down' },
      { event: 'reset' },
      { event: 'key', bindingId: 'held', phase: 'up' },
      { event: 'modifier', key: 'fn', phase: 'down' },
      { event: 'modifier', key: 'fn', phase: 'combo' }
    ])
  }, 30_000)

  it('uses OS-exclusive registration and releases it on unregister and stdin disconnect', async () => {
    const children: ChildProcessWithoutNullStreams[] = []
    const connect = () => {
      const child = spawn(bin, ['--shortcut-service'])
      children.push(child)
      let buffer = ''
      let sequence = 0
      const waiting = new Map<number, (value: Record<string, unknown>) => void>()
      child.stdout.on('data', (data) => {
        buffer += data.toString()
        let newline: number
        while ((newline = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1)
          let value: Record<string, unknown>
          try { value = JSON.parse(line) } catch { continue }
          if (typeof value.id === 'number') { waiting.get(value.id)?.(value); waiting.delete(value.id) }
        }
      })
      return {
        child,
        call: (request: Record<string, unknown>) => new Promise<Record<string, unknown>>((resolve, reject) => {
          const id = ++sequence
          const timer = setTimeout(() => { waiting.delete(id); reject(new Error('native RPC timeout')) }, 3_000)
          waiting.set(id, (value) => { clearTimeout(timer); resolve(value) })
          child.stdin.write(JSON.stringify({ id, ...request }) + '\n')
        })
      }
    }
    try {
      const first = connect(); const second = connect()
      const binding = { op: 'register', bindingId: 'test', keyCode: 80, modifiers: 6912 }
      expect(await first.call({ op: 'register', bindingId: 'function', keyCode: 90, modifiers: 0 })).toMatchObject({ ok: true })
      expect(await first.call({ op: 'unregister', bindingId: 'function' })).toMatchObject({ ok: true })
      expect(await first.call(binding)).toMatchObject({ ok: true })
      expect(await first.call(binding)).toMatchObject({ ok: true })
      expect(await second.call(binding)).toMatchObject({ ok: false, reason: 'registration-failed' })
      expect(await first.call({ op: 'unregister', bindingId: 'test' })).toMatchObject({ ok: true })
      expect(await second.call(binding)).toMatchObject({ ok: true })
      const closed = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('native helper did not exit after EOF')), 2_000)
        second.child.once('exit', () => { clearTimeout(timer); resolve() })
      })
      second.child.stdin.end()
      await closed
      expect(await first.call(binding)).toMatchObject({ ok: true })
      expect(await first.call({ op: 'shutdown' })).toMatchObject({ ok: true })
    } finally { for (const child of children) if (child.exitCode === null) child.kill() }
  }, 15_000)

  it('dispatches Carbon key-down/up from the native event queue without physical key injection', async () => {
    const source = readFileSync('scripts/fn-listener.swift', 'utf8')
    // Model permission denial at the OS API boundary; never open a real input tap in tests.
    const section = (source.split('// SHORTCUT_SERVICE_BEGIN')[1]?.split('// SHORTCUT_SERVICE_END')[0] ?? '')
      .replaceAll('CGPreflightListenEventAccess()', 'shortcutTestPermission()')
    const harness = join(dir, 'events.swift')
    const eventBin = join(dir, 'events')
    writeFileSync(harness, `import Cocoa\nimport Carbon\nfunc shortcutTestPermission() -> Bool { false }\n${section}\n
extension NativeShortcutService {
    func testEvents() {
        request(Data(#"{"id":1,"op":"register","bindingId":"queue-test","keyCode":79,"modifiers":6912}"#.utf8))
        request(Data(#"{"id":2,"op":"monitor-modifiers"}"#.utf8))
        let modifier = CGEvent(keyboardEventSource: nil, virtualKey: 63, keyDown: true)!
        modifier.flags = CGEventFlags(rawValue: 0x800000)
        modifierEvent(.flagsChanged, modifier)
        modifierEvent(.tapDisabledByTimeout, modifier)
        modifier.flags = CGEventFlags(rawValue: 0)
        modifierEvent(.flagsChanged, modifier)
        guard let binding = bindings["queue-test"] else { shutdown(); return }
        var hotkey = EventHotKeyID(signature: signature, id: binding.number)
        for kind in [kEventHotKeyPressed, kEventHotKeyPressed, kEventHotKeyReleased] {
            var event: EventRef?
            CreateEvent(nil, OSType(kEventClassKeyboard), UInt32(kind), GetCurrentEventTime(), 0, &event)
            if let event = event {
                SetEventParameter(event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID), MemoryLayout<EventHotKeyID>.size, &hotkey)
                PostEventToQueue(GetMainEventQueue(), event, EventPriority(kEventPriorityStandard))
                ReleaseEvent(event)
            }
        }
    }
}
let service = NativeShortcutService()
DispatchQueue.main.asyncAfter(deadline: .now() + 0.02) { service.testEvents() }
service.run()
`)
    execFileSync('/usr/bin/swiftc', ['-module-cache-path', join(dir, 'modules'), harness, '-o', eventBin])
    // An owned pipe keeps stdin open until the timer; the test runner's stdin may be EOF.
    const text = await new Promise<string>((resolve, reject) => {
      const child = spawn(eventBin)
      let output = ''
      let ending = false
      const timer = setTimeout(() => { child.kill(); reject(new Error('Carbon event test timed out')) }, 3_000)
      child.stdout.on('data', (data) => {
        output += data.toString()
        if (!ending && output.split('\n').some((line) => {
          try { const value = JSON.parse(line); return value.event === 'key' && value.phase === 'up' } catch { return false }
        })) {
          ending = true
          child.stdin.write('{"id":3,"op":"shutdown"}\n')
        }
      })
      child.once('error', (error) => { clearTimeout(timer); reject(error) })
      child.once('exit', (code) => {
        clearTimeout(timer)
        if (code === 0) resolve(output)
        else reject(new Error(`Carbon event test exited ${code}`))
      })
    })
    const output = text.trim().split('\n').map((line) => JSON.parse(line))
    expect(output).toContainEqual({ id: 1, ok: true })
    expect(output).toContainEqual({ id: 2, ok: false, reason: 'permission-denied' })
    expect(output).toContainEqual({ event: 'reset', reason: 'monitor-disabled' })
    expect(output.filter((value) => value.event === 'modifier')).toEqual([
      { event: 'modifier', key: 'fn', phase: 'down' }
    ])
    expect(output.filter((value) => value.event === 'key')).toEqual([
      { event: 'key', bindingId: 'queue-test', phase: 'down' },
      { event: 'key', bindingId: 'queue-test', phase: 'up' }
    ])
  }, 30_000)
})
