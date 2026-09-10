import { describe, expect, it } from 'vitest'
import { decodeShortcut, shortcutIdentity, shortcutFromKeyboardEvent, shortcutLabel, migrateShortcuts, carbonShortcut } from '../src/shared/shortcuts'

describe('S60-8 custom shortcut boundary', () => {
  it('canonicalizes modifier order and refuses duplicate modifiers and arbitrary input fields', () => {
    expect(decodeShortcut('meeting', { kind: 'key', code: 'Digit7', modifiers: ['command', 'control'] })).toEqual({
      ok: true, binding: { kind: 'key', code: 'Digit7', modifiers: ['control', 'command'] }
    })
    for (const modifiers of [['command', 'command'], ['fn'], [], ['shift']]) {
      expect(decodeShortcut('meeting', { kind: 'key', code: 'KeyA', modifiers }).ok).toBe(false)
    }
    expect(decodeShortcut('meeting', { kind: 'key', code: 'KeyA', modifiers: ['command'], extra: 1 }).ok).toBe(false)
    expect(decodeShortcut('__proto__', null).ok).toBe(false)
  })
  it.each(['KeyQ', 'KeyW', 'KeyC', 'KeyV', 'KeyX', 'KeyZ', 'KeyA'])('refuses to claim common Command shortcuts: %s', code => {
    expect(decodeShortcut('meeting', { kind: 'key', code, modifiers: ['command'] })).toEqual({ ok: false, reason: 'reserved' })
  })
  it('accepts bare F1–F20 while excluding out-of-range function keys and unmodified text', () => {
    for (let n = 1; n <= 20; n++) {
      const binding = { kind: 'key', code: `F${n}`, modifiers: [] } as const
      expect(decodeShortcut('meeting', binding)).toEqual({ ok: true, binding })
      expect(Number.isInteger(carbonShortcut(binding).keyCode)).toBe(true)
    }
    for (const code of ['F0', 'F21', 'F24', 'KeyA', 'Space', 'Enter']) {
      expect(decodeShortcut('meeting', { kind: 'key', code, modifiers: [] })).toEqual({ ok: false, reason: 'invalid' })
    }
  })
  it('permits configured chords but forbids unknown keys and ambiguous modifier gestures', () => {
    expect(decodeShortcut('meeting', { kind: 'key', code: 'Digit7', modifiers: ['command'] }).ok).toBe(true)
    expect(decodeShortcut('meeting', { kind: 'key', code: 'Power', modifiers: ['command'] }).ok).toBe(false)
    expect(decodeShortcut('meeting', { kind: 'modifier', key: 'fn', gesture: 'hold' }).ok).toBe(false)
    expect(decodeShortcut('speak', { kind: 'modifier', key: 'fn', gesture: 'hold' }).ok).toBe(true)
    expect(shortcutIdentity({ kind: 'modifier', key: 'fn', gesture: 'tap' })).toBe(shortcutIdentity({ kind: 'modifier', key: 'fn', gesture: 'double-tap' }))
  })
  it('records physical keys without capturing repeats, IME composition or unsupported keys', () => {
    const event = { code: 'Digit7', key: '7', metaKey: true, altKey: false, ctrlKey: false, shiftKey: false, repeat: false, isComposing: false }
    expect(shortcutFromKeyboardEvent(event)).toEqual({ kind: 'key', code: 'Digit7', modifiers: ['command'] })
    expect(shortcutFromKeyboardEvent({ ...event, repeat: true })).toBeNull()
    expect(shortcutFromKeyboardEvent({ ...event, isComposing: true })).toBeNull()
    expect(shortcutFromKeyboardEvent({ ...event, code: 'KeyA', metaKey: false })).toBeNull()
    expect(shortcutFromKeyboardEvent({ ...event, code: 'Unidentified' })).toBeNull()
  })
  it('maps the selected physical key and Carbon mask rather than interpreting an accelerator string', () => {
    const binding = { kind: 'key', code: 'Digit7', modifiers: ['control', 'command'] } as const
    expect(carbonShortcut(binding)).toEqual({ keyCode: 26, modifiers: 4352 })
    expect(shortcutLabel(binding)).toBe('⌃⌘7')
  })
  it('preserves a disabled old setup and migrates legacy single-modifier choices', () => {
    expect(migrateShortcuts({ hotkeySetup: 'restored', pttKey: 'fn' })).toEqual({ meeting: null, speak: null, cancel: null, captions: null })
    expect(migrateShortcuts({ pttKey: 'ropt' }).speak).toEqual({ kind: 'modifier', key: 'ropt', gesture: 'double-tap' })
    expect(migrateShortcuts({ pttKey: 'none' }).speak).toEqual({ kind: 'key', code: 'Space', modifiers: ['option'] })
  })
  it('does not re-enable cleared bindings and repairs malformed persisted entries independently', () => {
    expect(migrateShortcuts({ shortcuts: { meeting: null, speak: null, cancel: null, captions: null } }).speak).toBeNull()
    expect(migrateShortcuts({ shortcuts: { meeting: { kind: 'key', code: 'KeyQ', modifiers: ['command'] }, speak: null } }).meeting).toBeNull()
  })
})
