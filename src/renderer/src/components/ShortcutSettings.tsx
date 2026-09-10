import { useEffect, useRef, useState } from 'react'
import { IPC } from '@shared/ipc'
import { shortcutFromKeyboardEvent, type ModifierKey, type ShortcutAction, type ShortcutBinding, type ShortcutSnapshot, type ShortcutUpdateResult } from '@shared/shortcuts'
import { useUiLanguage } from '../language/UiLanguageProvider'
import { localizedShortcutLabel, shortcutGestureLabel } from '../settings/shortcutLabel'
import './ShortcutSettings.css'

const ACTIONS: ShortcutAction[] = ['meeting', 'speak', 'cancel', 'captions']
type Capture = { token?: string; cancelled: boolean; ending?: Promise<boolean> }

export function ShortcutSettings(): React.JSX.Element {
  const { text: t } = useUiLanguage()
  const [snapshot, setSnapshot] = useState<ShortcutSnapshot | null>(null)
  const [editor, setEditor] = useState<{ action: ShortcutAction; draft: ShortcutBinding } | null>(null)
  const [capturing, setCapturing] = useState(false)
  const [waitingRelease, setWaitingRelease] = useState(false)
  const [readAttempt, setReadAttempt] = useState(0)
  const [permissionNeeded, setPermissionNeeded] = useState(false)
  const [pending, setPending] = useState(false)
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null)
  const captureRef = useRef<Capture | null>(null)
  const mounted = useRef(false)
  const pushRevision = useRef(0)
  const recordedKey = useRef<ShortcutBinding>(null)
  const pressedKeys = useRef(new Set<string>())
  const actionName = (action: ShortcutAction): string => ({
    meeting: t('会議の開始・停止', 'Start or stop meeting'), speak: t('逐次通訳', 'Consecutive interpretation'),
    cancel: t('発話を取り消す', 'Cancel speech'), captions: t('字幕の表示・非表示', 'Show or hide captions')
  })[action]
  const bindingLabel = (binding: ShortcutBinding): string => localizedShortcutLabel(binding, t)

  const endCapture = async (capture: Capture): Promise<boolean> => {
    if (!capture.token) { capture.cancelled = true; return true }
    if (capture.ending) return capture.ending
    capture.ending = (async () => {
      try {
        await window.cockpit!.endShortcutCapture(capture.token!)
        if (captureRef.current === capture) {
          captureRef.current = null
          if (mounted.current) setCapturing(false)
        }
        return true
      } catch {
        if (mounted.current) setMessage({ error: true, text: t('キーの取得を終了できませんでした。もう一度中止してください。', 'Could not stop capturing keys. Try cancelling again.') })
        return false
      } finally { capture.ending = undefined }
    })()
    return capture.ending
  }
  const cancelEditor = async (): Promise<void> => {
    const capture = captureRef.current
    if (capture) capture.cancelled = true
    if (capture && !(await endCapture(capture))) return
    if (mounted.current) { setEditor(null); setCapturing(false); setMessage(null) }
  }
  const choose = async (binding: Exclude<ShortcutBinding, null>): Promise<void> => {
    const capture = captureRef.current
    if (!capture?.token || capture.cancelled || capture.ending) return
    if (!(await endCapture(capture)) || !mounted.current || capture.cancelled) return
    setEditor(current => current ? { ...current, draft: binding.kind === 'modifier'
      ? { ...binding, gesture: current.draft?.kind === 'modifier' ? current.draft.gesture : 'double-tap' } : binding } : null)
    setMessage(null)
  }
  const startCapture = async (action: ShortcutAction): Promise<void> => {
    if (captureRef.current || pending) return
    const capture: Capture = { cancelled: false }
    captureRef.current = capture
    recordedKey.current = null
    pressedKeys.current.clear()
    setWaitingRelease(false)
    setEditor({ action, draft: snapshot?.bindings[action] ?? null })
    setCapturing(true)
    setMessage(null)
    try {
      const { token } = await window.cockpit!.beginShortcutCapture()
      capture.token = token
      if (!mounted.current || capture.cancelled) await endCapture(capture)
    } catch {
      if (captureRef.current === capture) captureRef.current = null
      if (mounted.current) {
        setCapturing(false)
        setMessage({ error: true, text: t('キーを取得できませんでした。もう一度お試しください。', 'Could not capture a shortcut. Please try again.') })
      }
    }
  }

  useEffect(() => {
    mounted.current = true
    let current = true
    const bridge = window.cockpit
    let received = false
    const off = bridge?.on(IPC.M2R.SHORTCUTS_CHANGED, value => {
      received = true
      pushRevision.current += 1
      setSnapshot(value as ShortcutSnapshot)
    })
    void bridge?.getShortcuts().then(value => { if (current && !received) setSnapshot(value) }).catch(() => {
      if (current && !received) setMessage({ error: true, text: t('設定を読み込めませんでした。', 'Could not load settings.') })
    })
    return () => {
      mounted.current = false
      current = false
      off?.()
      const capture = captureRef.current
      if (capture) { capture.cancelled = true; void endCapture(capture) }
    }
  }, [readAttempt])

  useEffect(() => {
    if (!capturing) return
    const keydown = (event: KeyboardEvent): void => {
      pressedKeys.current.add(event.code)
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopImmediatePropagation()
        void cancelEditor()
        return
      }
      if (event.repeat || ['Shift', 'Control', 'Alt', 'Meta', 'Fn'].includes(event.key) || (event.key === 'Tab' && !event.metaKey && !event.ctrlKey && !event.altKey)) return
      event.preventDefault(); event.stopImmediatePropagation()
      const binding = shortcutFromKeyboardEvent(event)
      if (binding) { recordedKey.current = binding; setWaitingRelease(true); setMessage(null) }
      else setMessage({ error: true, text: t('⌘、⌥、⌃のいずれかを組み合わせてください。', 'Combine the key with ⌘, ⌥, or ⌃.') })
    }
    const keyup = (event: KeyboardEvent): void => {
      pressedKeys.current.delete(event.code)
      if (recordedKey.current) {
        if (!pressedKeys.current.size && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) void choose(recordedKey.current)
        return
      }
      const key = ({ MetaRight: 'rcmd', AltRight: 'ropt', ControlRight: 'rctrl', Fn: 'fn' } as Record<string, ModifierKey>)[event.code]
      if (key) void choose({ kind: 'modifier', key, gesture: 'double-tap' })
    }
    const blur = (): void => { void cancelEditor() }
    const off = window.cockpit?.on(IPC.M2R.SHORTCUT_CAPTURE, value => {
      const event = value as { token: string; key: ModifierKey }
      if (event.token === captureRef.current?.token) void choose({ kind: 'modifier', key: event.key, gesture: 'double-tap' })
    })
    window.addEventListener('keydown', keydown, true)
    window.addEventListener('keyup', keyup, true)
    window.addEventListener('blur', blur)
    return () => { off?.(); window.removeEventListener('keydown', keydown, true); window.removeEventListener('keyup', keyup, true); window.removeEventListener('blur', blur) }
  }, [capturing])

  const update = async (request: () => Promise<ShortcutUpdateResult>): Promise<void> => {
    if (pending || captureRef.current) return
    const revision = pushRevision.current
    setPending(true); setMessage(null); setPermissionNeeded(false)
    try {
      const result = await request()
      if (!mounted.current) return
      if (revision === pushRevision.current) setSnapshot(result.snapshot)
      if (result.ok) {
        setEditor(null)
        setMessage({ error: false, text: t('保存済み', 'Saved') })
      } else {
        const errors = {
          invalid: t('このキーの組み合わせは使えません。', 'This key combination is not supported.'),
          duplicate: t('このキーは別の操作で使用中です。', 'This shortcut is assigned to another action.'),
          reserved: t('このキーはmacOSで使用されています。', 'This shortcut is reserved by macOS.'),
          unavailable: t('このキーは利用できません。別のキーを選んでください。', 'This shortcut is unavailable. Choose another key.'),
          'permission-required': t('入力監視の許可が必要です。', 'Input Monitoring permission is required.'),
          'save-failed': t('設定を保存できませんでした。', 'Could not save settings.'),
          busy: t('発話が終わってから変更してください。', 'Wait until speech finishes before changing shortcuts.')
        }
        setPermissionNeeded(result.reason === 'permission-required')
        setMessage({ error: true, text: errors[result.reason] + (result.conflict ? ` ${actionName(result.conflict)}` : '') })
      }
    } catch { if (mounted.current) setMessage({ error: true, text: t('設定を保存できませんでした。', 'Could not save settings.') }) }
    finally { if (mounted.current) setPending(false) }
  }

  return <div className="shortcut-settings">
    <p className="settings-section-lead">{t('ほかのアプリを使っている間も操作できます。', 'Control the app while working in other apps.')}</p>
    {message && <p role={message.error ? 'alert' : 'status'} className={message.error ? 'shortcut-error' : 'settings-inline-note'}>{message.text}</p>}
    {permissionNeeded && <button type="button" className="secondary" onClick={() => void window.cockpit?.openPrivacySettings()}>{t('権限設定を開く…', 'Open permission settings…')}</button>}
    {!snapshot ? message?.error ? <button type="button" className="secondary" onClick={() => { setMessage(null); setReadAttempt(value => value + 1) }}>{t('再試行', 'Retry')}</button> : <p>{t('設定を読み込んでいます…', 'Loading settings…')}</p> : <>
      <div className="shortcut-list">{ACTIONS.map(action => <section className="shortcut-row" key={action} aria-labelledby={`shortcut-${action}`}>
        <div><h3 id={`shortcut-${action}`}>{actionName(action)}</h3><p className="shortcut-current"><bdi>{bindingLabel(snapshot.bindings[action])}</bdi></p>
          {snapshot.availability[action] === 'permission-required' && <p className="shortcut-error">{t('入力監視の許可が必要です。', 'Input Monitoring permission is required.')} <button className="link" onClick={() => void window.cockpit?.openPrivacySettings()}>{t('権限設定を開く…', 'Open permission settings…')}</button></p>}
          {snapshot.availability[action] === 'unavailable' && <p className="shortcut-error">{t('このキーは利用できません。別のキーを選んでください。', 'This shortcut is unavailable. Choose another key.')}</p>}
        </div>
        {editor?.action !== action ? <div className="shortcut-actions">
          <button type="button" className="secondary" disabled={pending || editor !== null} aria-label={t('{action}を変更', 'Change {action}', { action: actionName(action) })} onClick={() => void startCapture(action)}>{t('変更', 'Change')}</button>
          {snapshot.bindings[action] && <button type="button" className="secondary" disabled={pending || editor !== null} aria-label={t('{action}を解除', 'Remove {action}', { action: actionName(action) })} onClick={() => void update(() => window.cockpit!.setShortcut(action, null))}>{t('解除', 'Remove')}</button>}
        </div> : <div className="shortcut-editor">
          {capturing ? <p role="status">{waitingRelease ? t('キーを離してください。', 'Release the keys.') : t('キーを押してください。Escで中止します。', 'Press a shortcut. Esc cancels.')}</p> : <>
            <p className="shortcut-candidate"><bdi>{bindingLabel(editor.draft)}</bdi></p>
            {editor.draft?.kind === 'modifier' && <label>{t('押し方', 'Gesture')}<select value={editor.draft.gesture} onChange={event => setEditor({ ...editor, draft: { ...editor.draft as Extract<ShortcutBinding, { kind: 'modifier' }>, gesture: event.target.value as 'tap' | 'double-tap' | 'hold' } })}>
              {(['tap', 'double-tap', ...(action === 'speak' ? ['hold'] : [])] as const).map(gesture => <option key={gesture} value={gesture}>{shortcutGestureLabel(gesture as 'tap' | 'double-tap' | 'hold', t)}</option>)}
            </select></label>}
          </>}
          <div className="shortcut-actions">
            {!capturing && <button type="button" className="secondary" disabled={pending} onClick={() => void startCapture(action)}>{t('別のキー', 'Choose another key')}</button>}
            {!capturing && <button type="button" className="primary" disabled={pending || !editor.draft} onClick={() => void update(() => window.cockpit!.setShortcut(action, editor.draft))}>{t('保存', 'Save')}</button>}
            <button type="button" className="secondary" disabled={pending} onClick={() => void cancelEditor()}>{t('中止', 'Cancel')}</button>
          </div>
        </div>}
      </section>)}</div>
      <label className="shortcut-launch"><input type="checkbox" role="switch" checked={snapshot.launchAtLogin} disabled={pending || editor !== null} onChange={event => void update(() => window.cockpit!.setLaunchAtLogin(event.target.checked))} />{t('ログイン時に起動', 'Launch at login')}</label>
      {snapshot.legacyAssignmentsChanged && <button type="button" className="secondary" disabled={pending || editor !== null} onClick={() => void update(async () => {
        const settings = await window.cockpit!.saveSettings({ hotkeySetup: 'restored' })
        const latest = await window.cockpit!.getShortcuts()
        return settings.hotkeyClaimResult?.state === 'failed' ? { ok: false, reason: 'save-failed', snapshot: latest } : { ok: true, snapshot: latest }
      })}>{t('以前変更したキー割り当てを戻す', 'Restore previous key assignments')}</button>}
      <button type="button" className="secondary" disabled={pending || editor !== null} onClick={() => { void window.cockpit?.speakAssistShow().catch(() => setMessage({ error: true, text: t('発話アシストを開けませんでした。', 'Could not open Speaking Assist.') })) }}>{t('発話アシストを開く', 'Open Speaking Assist')}</button>
    </>}
  </div>
}
