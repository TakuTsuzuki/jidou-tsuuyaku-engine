import { shortcutLabel, type ShortcutBinding } from '@shared/shortcuts'

type Text = (japanese: string, english: string) => string
export const shortcutGestureLabel = (gesture: 'tap' | 'double-tap' | 'hold', t: Text): string =>
  gesture === 'hold' ? t('長押し', 'Hold') : gesture === 'double-tap' ? t('2回押す', 'Press twice') : t('1回押す', 'Press once')

/** Settings, the speech button and captions describe the same current binding. */
export function localizedShortcutLabel(binding: ShortcutBinding, t: Text): string {
  if (!binding) return t('未設定', 'Not set')
  if (binding.kind === 'key') return shortcutLabel(binding)
  const key = { fn: 'Fn', rcmd: t('右 ⌘ Command', 'Right ⌘ Command'), ropt: t('右 ⌥ Option', 'Right ⌥ Option'), rctrl: t('右 ⌃ Control', 'Right ⌃ Control') }[binding.key]
  return `${key} · ${shortcutGestureLabel(binding.gesture, t)}`
}
