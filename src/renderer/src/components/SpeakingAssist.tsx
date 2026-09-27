import { useEffect, useRef, useState } from 'react'
import { IPC } from '@shared/ipc'
import type { AppStatus, SpeakState } from '@shared/types'
import type { LanguagePreferencesSnapshot } from '@shared/languagePreferences'
import { CORE_LANGUAGE_METADATA, isCoreLanguageId } from '@shared/coreLanguages'
import { consecutiveStartView } from '@shared/consecutiveStart'
import { InterpretButton } from './InterpretButton'
import { useUiLanguage } from '../language/UiLanguageProvider'
import appIcon from '../../../../build/icon.png'
import './SpeakingAssist.css'

export function SpeakingAssist(): React.JSX.Element {
  const { text: t, language: uiLanguage } = useUiLanguage()
  const [state, setState] = useState<SpeakState | null>(null)
  const [status, setStatus] = useState<AppStatus | null>(null)
  const [preferences, setPreferences] = useState<LanguagePreferencesSnapshot | null>(null)
  const [error, setError] = useState<'read' | 'action' | 'open' | 'close' | 'language' | null>(null)
  const [pending, setPending] = useState<'speech' | 'window' | null>(null)
  const [languageApplying, setLanguageApplying] = useState(false)
  const [readAttempt, setReadAttempt] = useState(0)
  const speechRevision = useRef(0)
  const mounted = useRef(false)
  const requestId = useRef(0)

  const acceptPreferences = (next: LanguagePreferencesSnapshot): void =>
    setPreferences(previous => !previous || previous.preferences.revision <= next.preferences.revision ? next : previous)

  useEffect(() => {
    mounted.current = true
    let current = true
    let speechPush = false
    let statusPush = false
    const bridge = window.speakingAssist
    const receivePreferences = (next: LanguagePreferencesSnapshot): void => {
      if (current) acceptPreferences(next)
    }
    const offs = [
      bridge?.on(IPC.M2R.SPEAK_STATE, value => {
        speechPush = true; speechRevision.current += 1
        if (current) { setState(value as SpeakState); setError(null) }
      }),
      bridge?.on(IPC.M2R.STATUS, value => { statusPush = true; if (current) setStatus(value as AppStatus) }),
      bridge?.on(IPC.M2R.LANGUAGE_PREFERENCES_SNAPSHOT, value => receivePreferences(value as LanguagePreferencesSnapshot))
    ]
    const failed = (): void => { if (current) setError('read') }
    void bridge?.getSpeakState().then(value => { if (current && !speechPush) setState(value) }).catch(() => { if (!speechPush) failed() })
    void bridge?.getStatus().then(value => { if (current && !statusPush) setStatus(value) }).catch(() => { if (!statusPush) failed() })
    void bridge?.languagePreferencesSnapshot().then(result => { if (result.ok) receivePreferences(result.snapshot); else failed() }).catch(failed)
    return () => { current = false; mounted.current = false; offs.forEach(off => off?.()) }
  }, [readAttempt])

  const act = async (action: () => Promise<unknown>, failure: 'action' | 'open' | 'close' = 'action'): Promise<void> => {
    if ((failure === 'open' && pending) || (failure === 'close' && pending === 'window')) return
    const id = ++requestId.current
    const revision = speechRevision.current
    setPending(failure === 'action' ? 'speech' : 'window'); setError(null)
    try { await action() }
    catch { if (mounted.current && id === requestId.current && revision === speechRevision.current) setError(failure) }
    finally { if (mounted.current && id === requestId.current) setPending(null) }
  }
  /** S4-7: 相手の言語をその場で選ぶ(同じ言語・未選択で通訳を始められないとき)。本体のヘッダーと同じコマンド */
  const chooseOtherLanguage = async (raw: string): Promise<void> => {
    const current = preferences?.preferences
    if (!current || languageApplying || !isCoreLanguageId(raw) || raw === current.otherLanguage) return
    setLanguageApplying(true); setError(null)
    try {
      const result = await window.speakingAssist!.languagePreferencesCommand({
        kind: 'set_pair', selfLanguage: current.selfLanguage, otherLanguage: raw, expectedRevision: current.revision
      })
      if (!mounted.current) return
      if (result.ok) acceptPreferences(result.snapshot)
      else setError('language')
    } catch {
      if (mounted.current) setError('language')
    } finally {
      if (mounted.current) setLanguageApplying(false)
    }
  }
  const phase = state?.phase ?? 'idle'
  const terminal = state?.phase === 'idle' ? state.terminal : undefined
  const terminalKind = terminal?.kind === 'playback' ? terminal.outcome.kind : terminal?.kind
  const failed = terminalKind === 'failed' || terminalKind === 'undelivered'
  // S4-7(AP-128): 始められない理由・準備中は、本体の発話ドックと同じ判定から導く
  const start = consecutiveStartView({
    state, guard: status?.consecutiveGuard, language: uiLanguage, meetingActive: status?.listening === true
  })
  // 準備中・始められない理由が出ている間は、前回の発話の失敗色を引きずらない
  const alertTone = start.preparing ? false : start.notice ? start.notice.pressed : failed
  const phaseText = start.preparing ? t('準備しています…「聞いています」と出たら話してください', 'Preparing… Start speaking when you see “Listening”.')
    : start.notice ? start.notice.text
    : terminalKind === 'cancelled' ? t('発話を取り消しました。', 'Speech cancelled.')
    : failed ? terminal?.kind === 'playback' ? t('音声を送れませんでした。', 'Could not send the audio.') : t('通訳できませんでした。もう一度お話しください。', 'Interpretation failed. Please try speaking again.')
      : phase === 'recording' ? t('聞いています…（もう一度タップで送出）', 'Listening… Tap again to send')
        : phase === 'translating' ? t('翻訳中', 'Translating')
          : phase === 'speaking' ? t('音声を送っています…', 'Sending audio…')
            : phase === 'live' ? t('同時通訳中', 'Simultaneous interpretation is on')
              : t('待機中', 'Standby')
  const text = state?.phase === 'recording' ? state.partial : state?.phase === 'translating' ? state.partial || state.source
    : state?.phase === 'speaking' || state?.phase === 'live' ? state.text : ''
  const languageReady = preferences?.hydration === 'ready' && !preferences.pending && preferences.preferences.otherLanguage !== null &&
    !languageApplying && !start.blocked
  const otherLanguageChoices = preferences?.hydration === 'ready' && start.notice?.action === 'select_other_language'
    ? preferences.selectableLanguages.filter(id => id !== preferences.preferences.selfLanguage)
    : null
  const source = preferences ? CORE_LANGUAGE_METADATA[preferences.preferences.selfLanguage] : null
  const target = preferences?.preferences.otherLanguage ? CORE_LANGUAGE_METADATA[preferences.preferences.otherLanguage] : null

  return <main className="speaking-assist" aria-labelledby="speaking-assist-app speaking-assist-title">
    <header className="speaking-assist-header">
      <div className="speaking-assist-brand"><img src={appIcon} alt="" width={28} height={28} /><span id="speaking-assist-app" lang="ja" dir="ltr">自動通訳くん</span></div>
      <button type="button" className="secondary" aria-label={t('ウィンドウを閉じる', 'Close window')}
        title={phase !== 'idle' ? t('ウィンドウだけを閉じます。発話は続きます。', 'Closes the window. Speech continues.') : undefined}
        onClick={() => void act(() => window.speakingAssist!.close(), 'close')}>×</button>
    </header>
    <h1 id="speaking-assist-title">{t('発話アシスト', 'Speaking Assist')}</h1>
    {source && target ? <p className="speaking-assist-languages" dir="ltr">
      <span lang={source.id} dir={source.direction}>{source.endonym}</span><span aria-hidden="true"> → </span><span lang={target.id} dir={target.direction}>{target.endonym}</span>
    </p> : <p>{t('本体で通訳する言語を選んでください。', 'Choose your interpretation languages in the main window.')}</p>}
    <p className={`speaking-assist-state${alertTone ? ' is-error' : ''}`} role={alertTone ? 'alert' : 'status'}>{state ? phaseText : t('状態を確認しています…', 'Checking status…')}</p>
    {preferences && otherLanguageChoices && <label className="speaking-assist-language-choice">
      <span>{t('相手の言語', 'Other language')}</span>
      <select value={preferences.preferences.otherLanguage !== null && otherLanguageChoices.includes(preferences.preferences.otherLanguage) ? preferences.preferences.otherLanguage : ''}
        disabled={languageApplying || preferences.pending}
        onChange={event => void chooseOtherLanguage(event.target.value)}>
        <option value="">{t('選択してください', 'Choose a language')}</option>
        {otherLanguageChoices.map(id => <option key={id} value={id} lang={id} dir="auto">{CORE_LANGUAGE_METADATA[id].endonym}</option>)}
      </select>
    </label>}
    {text && <p className="speaking-assist-text" dir="auto">{text}</p>}
    {status?.virtualMicLabel === null && <p className="speaking-assist-error">{t('仮想マイクが見つかりません。本体で音声設定を確認してください。', 'Virtual microphone not found. Check audio settings in the main window.')}</p>}
    {error && <p role="alert" className="speaking-assist-error">{error === 'read' ? t('状態を読み込めませんでした。', 'Could not load the current status.')
      : error === 'open' ? t('本体を開けませんでした。もう一度お試しください。', 'Could not open the main window. Please try again.')
        : error === 'close' ? t('ウィンドウを閉じられませんでした。', 'Could not close the window.')
          : error === 'language' ? t('相手の言語を変更できませんでした。もう一度お試しください。', 'Could not change the other language. Please try again.')
          : t('操作を反映できませんでした。もう一度お試しください。', 'Could not apply your choice. Please try again.')}</p>}
    {error === 'read' && <button type="button" className="secondary" onClick={() => { setError(null); setReadAttempt(value => value + 1) }}>{t('再試行', 'Retry')}</button>}
    <div className="speaking-assist-actions">
      <InterpretButton phase={phase} pttKey="none" pttReady={false} disabled={!state || !languageReady || pending === 'window'}
        preparing={start.preparing} blockedReason={start.blocked ? start.notice?.text : undefined}
        onAction={action => void act(() => window.speakingAssist!.speakPtt(action))}
        onCancel={() => void act(() => window.speakingAssist!.speakCancel())} />
      {state && (phase !== 'idle' || pending === 'speech' || start.preparing) && phase !== 'live' && <button type="button" className="secondary" onClick={() => void act(() => window.speakingAssist!.speakCancel())}>{t('発話を取り消す', 'Cancel speech')}</button>}
    </div>
    <button type="button" className="secondary speaking-assist-main" disabled={pending !== null} onClick={() => void act(() => window.speakingAssist!.openMain(), 'open')}>{t('本体を開く', 'Open main window')}</button>
  </main>
}
