import { usePricingModel } from '../billing/PricingModelProvider'
import { UI_LANGUAGES, UI_LANGUAGE_NAMES, resolveUiLanguage, uiLanguageDirection } from '@shared/uiLanguage'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import type { SafeSettings, SettingsPatch, UiLanguagePreference, WritableCalendar } from '@shared/types'
import { localMeetingRetentionDisclosure } from '@shared/retention'
import { formatGlossary, parseGlossary } from '@shared/brief'
import { EditionCredentialSettings } from '@edition/renderer'
import { SettingsLanguageEditor } from './language/SettingsLanguageEditor'
import { useUiLanguage } from '../language/UiLanguageProvider'
import { ShortcutSettings } from './ShortcutSettings'
import { MyCalendarsPicker } from './MyCalendarsPicker'
import type { MyCalendarsView } from '@shared/myCalendars'

const TEXT_SAVE_DELAY_MS = 450

type SettingsSection = 'general' | 'language' | 'meeting' | 'shortcuts' | 'audio' | 'privacy' | 'account'
type SaveState = 'idle' | 'saving' | 'saved' | 'error'

const SECTIONS: readonly { id: SettingsSection; ja: string; en: string }[] = [
  { id: 'general', ja: '一般', en: 'General' },
  { id: 'language', ja: '言語', en: 'Languages' },
  { id: 'meeting', ja: '会議', en: 'Meeting' },
  { id: 'shortcuts', ja: 'ショートカット', en: 'Shortcuts' },
  { id: 'audio', ja: '音声', en: 'Audio' },
  { id: 'privacy', ja: '保存とプライバシー', en: 'Storage & privacy' },
  { id: 'account', ja: 'アカウント', en: 'Account' }
]

const FOCUSABLE = [
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'a[href]',
  '[tabindex]:not([tabindex="-1"])'
].join(',')

function mergeSafeSettings(base: SafeSettings, patch: SettingsPatch): SafeSettings {
  const { openaiApiKey, ...visible } = patch
  return {
    ...base,
    ...visible,
    ...(openaiApiKey === undefined ? {} : { hasOpenaiKey: openaiApiKey.trim().length > 0 })
  }
}

/** S25: read-only device facts owned by the main-process audio runtime. */
export interface DeviceStatusInfo {
  activeMicLabel: string | null
  systemMicLabel: string | null
  virtualMicLabel: string | null
}

/** Stable, infrequent preferences; meeting-time processing mode stays in Header. */
import { freshLedger, preferenceAvailable, preferenceHidden } from 'onedari'
import { onedariStore, readPaidFacts } from '../onedari/host'

export function SettingsModal({
  deviceInfo,
  focusSection,
  onClose,
  onSaved,
  onOpenGuide,
  onOpenBilling,
  dedicatedBilling = false,
  onOpenTipJar,
  onOpenPowerUp,
  onAccountStateChanged,
  billingButtonRef,
  diagnosticButtonRef,
  modalRef,
  suspended = false
}: {
  deviceInfo: DeviceStatusInfo
  focusSection?: 'apiKey' | 'devices' | 'consent' | 'calendar' | null
  onClose: () => void
  onSaved?: (settings: SafeSettings) => void
  onOpenGuide?: () => void
  dedicatedBilling?: boolean
  onOpenBilling: () => void
  onOpenTipJar?: () => void
  onOpenPowerUp?: () => void
  onAccountStateChanged?: () => void
  billingSummary?: string
  billingButtonRef?: RefObject<HTMLButtonElement | null>
  diagnosticButtonRef?: RefObject<HTMLButtonElement | null>
  modalRef?: RefObject<HTMLDivElement | null>
  suspended?: boolean
}): React.JSX.Element | null {
  const pricingView = usePricingModel()
  const uiLanguage = useUiLanguage()
  const t = uiLanguage.text
  const [s, setS] = useState<SafeSettings | null>(null)
  const [, setTipNudgeOptIn] = useState(false)
  const [activeSection, setActiveSection] = useState<SettingsSection>(
    focusSection === 'apiKey' || focusSection === 'consent' ? 'account' : focusSection === 'devices' ? 'audio' : focusSection === 'calendar' ? 'privacy' : 'general'
  )
  const [openaiKeyDraft, setOpenaiKeyDraft] = useState('')
  const [glossaryText, setGlossaryText] = useState('')
  const [saveState, setSaveState] = useState<SaveState>('idle')
  /** S73: 直近の許可要求が拒否されたときだけ案内を出す(OS 設定を開く導線) */
  const [calendarAccessDenied, setCalendarAccessDenied] = useState(false)
  const [writableCalendars, setWritableCalendars] = useState<WritableCalendar[]>([])
  /** S78-4: 自分のカレンダーの選択肢と状態。未設定・失効の間は推定を初期チェックにして「決定」を待つ */
  const [myCalendars, setMyCalendars] = useState<MyCalendarsView | null>(null)
  const [myCalendarsDraft, setMyCalendarsDraft] = useState<string[]>([])
  const loadMyCalendars = useCallback(async (): Promise<void> => {
    try {
      const view = await window.cockpit?.myCalendars?.()
      if (!view) return
      setMyCalendars(view)
      setMyCalendarsDraft(view.selected)
    } catch {
      setMyCalendars(null)
    }
  }, [])
  /** S73-7: カレンダーに予定が無い直近の会議を遡って残すか聞く */
  const [backfill, setBackfill] = useState<
    | { phase: 'idle' }
    | { phase: 'ask'; candidates: Array<{ stamp: string; title: string; startMs: number }>; selected: string[] }
    | { phase: 'running'; count: number }
    | { phase: 'done'; written: number; failed: number; message?: string }
  >({ phase: 'idle' })
  const loadBackfill = useCallback(async (): Promise<void> => {
    try {
      const candidates = await window.cockpit?.calendarBackfillCandidates?.() ?? []
      // 開発中の試し録音も混ざるため一括では書かない。既定では直近の 1 件だけ選ぶ
      setBackfill(candidates.length > 0
        ? { phase: 'ask', candidates, selected: [candidates[0].stamp] }
        : { phase: 'idle' })
    } catch {
      setBackfill({ phase: 'idle' })
    }
  }, [])
  const runBackfill = async (stamps: string[]): Promise<void> => {
    setBackfill({ phase: 'running', count: stamps.length })
    try {
      const result = await window.cockpit?.calendarBackfill?.(stamps) ?? { written: 0, failed: stamps.length }
      setBackfill({ phase: 'done', ...result })
    } catch (error) {
      setBackfill({ phase: 'done', written: 0, failed: stamps.length, message: (error as Error).message })
    }
  }
  const dialogRef = useRef<HTMLDivElement>(null)
  const navRef = useRef<HTMLElement>(null)
  const titleRef = useRef<HTMLHeadingElement>(null)
  const sRef = useRef<SafeSettings | null>(null)
  const dirtyPatchRef = useRef<SettingsPatch>({})
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const editRevisionRef = useRef(0)
  const saveTaskRef = useRef<Promise<boolean> | null>(null)

  useEffect(() => { sRef.current = s }, [s])


  useEffect(() => {
    let current = true
    void window.cockpit?.listCalendars?.().then((calendars) => {
      if (current) setWritableCalendars(calendars)
    }).catch(() => { if (current) setWritableCalendars([]) })
    void window.cockpit?.getSettings().then((loaded) => {
      if (!current || !loaded) return
      sRef.current = loaded
      setS(loaded)
      setGlossaryText(formatGlossary(loaded.meetingBrief.glossary))
      if (loaded.calendarSync) void loadBackfill()
      void loadMyCalendars()
      window.setTimeout(() => {
        const target = focusSection ? document.getElementById(`settings-${focusSection}`) : null
        target?.scrollIntoView?.({ block: 'center' })
        if (focusSection === 'consent' && target) target.focus({ preventScroll: true })
        else titleRef.current?.focus({ preventScroll: true })
      }, 0)
    })
    return () => { current = false }
  }, [focusSection])

  const flushPending = useCallback(async (): Promise<boolean> => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current)
      saveTimerRef.current = null
    }
    if (saveTaskRef.current) return saveTaskRef.current
    if (Object.keys(dirtyPatchRef.current).length === 0) return true

    const task = (async (): Promise<boolean> => {
      while (Object.keys(dirtyPatchRef.current).length > 0) {
        const patch = { ...dirtyPatchRef.current }
        const revision = editRevisionRef.current
        setSaveState('saving')
        let result: SafeSettings | undefined
        try {
          result = await window.cockpit?.saveSettings(patch)
          if (!result) throw new Error('settings_unavailable')
        } catch {
          // Dirty values stay owned here until acknowledged. A failed older
          // request cannot restore its values over newer user edits.
          if (revision !== editRevisionRef.current) continue
          setSaveState('error')
          return false
        }
        for (const key of Object.keys(patch) as (keyof SettingsPatch)[]) {
          if (dirtyPatchRef.current[key] === patch[key]) delete dirtyPatchRef.current[key]
        }
        const merged = mergeSafeSettings(result, dirtyPatchRef.current)
        sRef.current = merged
        setS(merged)
        onSaved?.(result)
      }
      setSaveState('saved')
      return true
    })()
    saveTaskRef.current = task
    try {
      return await task
    } finally {
      saveTaskRef.current = null
    }
  }, [onSaved])

  useEffect(() => () => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
  }, [])

  const scheduleSave = (patch: SettingsPatch, delayMs = 0): void => {
    const current = sRef.current
    if (current) {
      const next = mergeSafeSettings(current, patch)
      sRef.current = next
      setS(next)
    }
    dirtyPatchRef.current = { ...dirtyPatchRef.current, ...patch }
    editRevisionRef.current += 1
    setSaveState('saving')
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
    if (delayMs === 0) {
      saveTimerRef.current = null
      void flushPending()
    } else {
      saveTimerRef.current = setTimeout(() => {
        saveTimerRef.current = null
        void flushPending()
      }, delayMs)
    }
  }

  const requestClose = useCallback(async (): Promise<void> => {
    if (await flushPending()) onClose()
  }, [flushPending, onClose])

  useEffect(() => {
    if (suspended) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        void requestClose()
        return
      }
      if (event.key !== 'Tab' || !dialogRef.current) return
      const focusable = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE))
        .filter((element) => !element.hidden && element.getAttribute('aria-hidden') !== 'true')
      if (focusable.length === 0) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      const active = document.activeElement as HTMLElement | null
      const activeIsControl = active ? focusable.includes(active) : false
      if (event.shiftKey && (active === first || !activeIsControl)) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && (active === last || !activeIsControl)) {
        event.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [requestClose, suspended])

  useEffect(() => {
    let frame = 0
    const revealActiveSection = (): void => {
      window.cancelAnimationFrame(frame)
      frame = window.requestAnimationFrame(() => {
        const nav = navRef.current
        if (!nav || nav.scrollWidth <= nav.clientWidth + 1) return
        nav.querySelector<HTMLElement>('[aria-current="page"]')
          ?.scrollIntoView({ block: 'nearest', inline: 'center' })
      })
    }
    revealActiveSection()
    window.addEventListener('resize', revealActiveSection)
    return () => {
      window.removeEventListener('resize', revealActiveSection)
      window.cancelAnimationFrame(frame)
    }
  }, [activeSection])

  if (suspended) return null

  const selectSection = (section: SettingsSection): void => {
    setActiveSection(section)
    window.setTimeout(() => {
      if (modalRef?.current) modalRef.current.scrollTop = 0
      document.getElementById(`settings-panel-${section}`)?.focus({ preventScroll: true })
    }, 0)
  }

  const setBriefField = (field: 'agenda' | 'participants' | 'myRole', value: string): void => {
    const current = sRef.current
    if (!current) return
    scheduleSave({ meetingBrief: { ...current.meetingBrief, [field]: value } }, TEXT_SAVE_DELAY_MS)
  }

  const saveCredential = async (value: string): Promise<void> => {
    dirtyPatchRef.current = { ...dirtyPatchRef.current, openaiApiKey: value }
    editRevisionRef.current += 1
    if (await flushPending()) setOpenaiKeyDraft('')
  }

  const micFollowing = !!s && !!deviceInfo.activeMicLabel && !!deviceInfo.systemMicLabel &&
    deviceInfo.activeMicLabel === deviceInfo.systemMicLabel

  return (
    <div className="modal-backdrop" onMouseDown={(event) => {
      if (event.target === event.currentTarget) void requestClose()
    }}>
      <div ref={dialogRef} className="modal settings-modal" role="dialog" aria-modal="true" aria-labelledby="settings-title">
        <header className="settings-modal-header">
          <h1 id="settings-title" ref={titleRef} tabIndex={-1}>{t('設定', 'Settings')}</h1>
          <button type="button" className="settings-close" aria-label={t('設定を閉じる', 'Close settings')} onClick={() => void requestClose()}><span aria-hidden="true">×</span></button>
        </header>

        {!s ? (
          <div className="settings-loading" role="status">{t('設定を読み込んでいます…', 'Loading settings…')}</div>
        ) : (
          <div className="settings-layout">
            <nav ref={navRef} className="settings-nav" aria-label={t('設定項目', 'Settings sections')}>
              {SECTIONS.map((section) => (
                <button
                  key={section.id}
                  type="button"
                  className={activeSection === section.id ? 'is-active' : ''}
                  aria-current={activeSection === section.id ? 'page' : undefined}
                  onClick={() => selectSection(section.id)}
                >
                  {t(section.ja, section.en)}
                </button>
              ))}
            </nav>

            <main ref={modalRef} className="modal-scroll-content settings-panel-scroll">
              {activeSection === 'general' && (
                <section id="settings-panel-general" className="settings-panel" tabIndex={-1} aria-labelledby="settings-general-heading">
                  <h2 id="settings-general-heading">{t('一般', 'General')}</h2>
                  <label className="settings-field settings-field-inline app-language-setting">
                    <span>{t('アプリの表示言語', 'App language')} <small>{t('会議の言語は変わりません', 'Meeting languages stay unchanged')}</small></span>
                    <select
                      aria-label={t('アプリの表示言語', 'App language')}
                      value={s.uiLanguage}
                      onChange={(event) => scheduleSave({ uiLanguage: event.target.value as UiLanguagePreference })}
                    >
                      <option value="system">{t('システム設定に合わせる', 'Use system setting')} ({UI_LANGUAGE_NAMES[resolveUiLanguage('system', navigator.language)]})</option>
                      {UI_LANGUAGES.map(language => <option key={language} value={language} lang={language} dir={uiLanguageDirection(language)}>{UI_LANGUAGE_NAMES[language]}</option>)}
                    </select>
                  </label>
                  <label className="privacy-toggle">
                    <input
                      type="checkbox"
                      role="switch"
                      aria-labelledby="settings-meeting-indicator-label"
                      aria-describedby="settings-meeting-indicator-help"
                      checked={s.showMeetingIndicator}
                      onChange={(event) => scheduleSave({ showMeetingIndicator: event.target.checked })}
                    />
                    <span>
                      <span id="settings-meeting-indicator-label">{t('会議中のインジケーター', 'Meeting indicator')}</span>
                      <small id="settings-meeting-indicator-help">{t('会議中は画面右下に表示します。', 'Shown at the bottom right during meetings.')}</small>
                    </span>
                  </label>
                  {/* S77-1: display-only axis of transcriptDisplay; the pane's format/speakers controls share the same object. */}
                  <label className="privacy-toggle">
                    <input
                      type="checkbox"
                      role="switch"
                      aria-labelledby="settings-transcript-turns-label"
                      aria-describedby="settings-transcript-turns-help"
                      checked={s.transcriptDisplay.grouping === 'turn'}
                      onChange={(event) => scheduleSave({
                        transcriptDisplay: { ...s.transcriptDisplay, grouping: event.target.checked ? 'turn' : 'utterance' }
                      })}
                    />
                    <span>
                      <span id="settings-transcript-turns-label">{t('発言をまとめて表示', 'Group speech into paragraphs')}</span>
                      <small id="settings-transcript-turns-help">{t('同じ人が続けて話した内容を一つの段落にまとめます。オフでは発話ごとに行を分けます。', 'Consecutive speech from the same person is shown as one paragraph. When off, each utterance gets its own line.')}</small>
                    </span>
                  </label>
                  {(() => {
                    // S70-1: the switch exists only for people who paid. The engine reads the preference at its next evaluation (onedari O3-7).
                    const paid = readPaidFacts()
                    const store = onedariStore()
                    const ledger = store.read()
                    const unlocked = preferenceAvailable(paid)
                    const hidden = preferenceHidden(ledger?.preference ?? 'default', paid)
                    const record = { monthlySupportActive: paid.monthlyActive }
                    if (!unlocked) {
                      return <div className="privacy-toggle tip-nudge-setting is-locked" data-tip-nudge-setting="locked">
                        <input type="checkbox" disabled checked={false} aria-describedby="settings-tip-nudge-locked-help" aria-label={t('おねだりを表示しない', 'Hide the little requests for support')} />
                        <span>
                          <span>{t('おねだりを表示しない', 'Hide the little requests for support')}</span>
                          <small id="settings-tip-nudge-locked-help">{t('投げ銭をすると、これを消せます。', 'A tip unlocks this switch.')}{' '}
                            <button type="button" className="link" onClick={() => (onOpenTipJar ?? onOpenBilling)()}>{t('投げ銭はこちら', 'Tip jar')}</button></small>
                        </span>
                      </div>
                    }
                    return <label className="privacy-toggle tip-nudge-setting" data-tip-nudge-setting={record.monthlySupportActive ? 'monthly' : 'paid'}>
                      <input
                        type="checkbox"
                        checked={hidden}
                        onChange={(event) => { store.write({ ...(ledger ?? freshLedger(Date.now())), preference: event.target.checked ? 'off' : 'on' }); setTipNudgeOptIn(!event.target.checked) }}
                      />
                      <span>{t('おねだりを表示しない', 'Hide the little requests for support')}<small>{record.monthlySupportActive
                        ? t('月額プランなので、最初から入っています。外すと週1回、また来ます。', 'Ticked from the start on the monthly plan. Untick it and they come back once a week.')
                        : t('応援ありがとうございます。払った方には週1回になります。チェックを入れると、もう出ません。', 'Thank you for your support. Once you have paid they come once a week. Tick this and they never return.')}</small></span>
                    </label>
                  })()}
                  <label className="privacy-toggle boost-confirm-setting">
                    <input
                      type="checkbox"
                      checked={s.confirmBeforeBoost}
                      onChange={(event) => scheduleSave({ confirmBeforeBoost: event.target.checked })}
                    />
                    <span>{t('クラウド利用前に確認', 'Confirm before using cloud AI')}<small>{t('送信するデータと料金を確認します', 'Review data sharing and cost')}</small></span>
                  </label>
                </section>
              )}

              {activeSection === 'language' && (
                <section id="settings-panel-language" className="settings-panel" tabIndex={-1} aria-labelledby="settings-language-heading">
                  <h2 id="settings-language-heading">{t('言語', 'Meeting languages')}</h2>
                  <SettingsLanguageEditor showHeading={false} />
                </section>
              )}

              {activeSection === 'meeting' && (
                <section id="settings-panel-meeting" className="settings-panel" tabIndex={-1} aria-labelledby="settings-meeting-heading">
                  <h2 id="settings-meeting-heading">{t('会議', 'Meeting')}</h2>
                  <p className="settings-section-lead">{t('固有名詞や議事録の精度に使います。', 'Helps with names and meeting notes.')}</p>
                  <label className="settings-field">
                    <span>{t('議題', 'Agenda')} <small>{t('議事録タイトルにも使います', 'Also used for the minutes title')}</small></span>
                    <input type="text" value={s.meetingBrief.agenda} placeholder={t('例：新製品の価格戦略レビュー', 'Example: New product pricing review')} onChange={(event) => setBriefField('agenda', event.target.value)} />
                  </label>
                  <label className="settings-field">
                    <span>{t('参加者', 'Participants')}</span>
                    <input type="text" value={s.meetingBrief.participants} placeholder={t('例：山田（営業）、Smith（US本社）', 'Example: Alex (Sales), Priya (US HQ)')} onChange={(event) => setBriefField('participants', event.target.value)} />
                  </label>
                  <label className="settings-field">
                    <span>{t('用語集', 'Glossary')} <small>{t('「原語 = 訳語」を1行ずつ入力します', 'Enter one “source term = translation” per line')}</small></span>
                    <textarea rows={6} value={glossaryText} placeholder={t('ACME = アクミー\nPMF = プロダクトマーケットフィット', 'ACME = Acme\nPMF = product-market fit')} onChange={(event) => {
                      const value = event.target.value
                      setGlossaryText(value)
                      const current = sRef.current
                      if (current) scheduleSave({ meetingBrief: { ...current.meetingBrief, glossary: parseGlossary(value) } }, TEXT_SAVE_DELAY_MS)
                    }} />
                  </label>
                  {/* S75-3: 通話(マイク入力と音声出力を同時に使うアプリ)が続いたら議事録を取るか聞く */}
                  <label className="privacy-toggle">
                    <input
                      type="checkbox"
                      role="switch"
                      aria-labelledby="settings-meeting-call-prompt-label"
                      aria-describedby="settings-meeting-call-prompt-help"
                      checked={s.meetingCallPrompt}
                      onChange={(event) => scheduleSave({ meetingCallPrompt: event.target.checked })}
                    />
                    <span>
                      <span id="settings-meeting-call-prompt-label">{t('会議が始まったら議事録を取るか聞く', 'Ask to take minutes when a meeting starts')}</span>
                      <small id="settings-meeting-call-prompt-help">{t(
                        'マイクと音声出力を同時に使うアプリ(Zoom・Teams・ブラウザのMeetなど)が10秒続いたら、通知で聞きます。音声の中身は聞きません。Aqua Voiceなどの音声入力は数えません。カレンダー連携がオンなら、予定の開始時にも聞きます。',
                        'When an app uses the microphone and speaker at the same time for 10 seconds (Zoom, Teams, Meet in a browser, etc.), a notification asks you. The app does not listen to the audio. Dictation apps such as Aqua Voice are not counted. With calendar sync on, it also asks when an event starts.'
                      )}</small>
                    </span>
                  </label>
                </section>
              )}

              {activeSection === 'shortcuts' && (
                <section id="settings-panel-shortcuts" className="settings-panel" tabIndex={-1} aria-labelledby="settings-shortcuts-heading">
                  <h2 id="settings-shortcuts-heading">{t('ショートカット', 'Shortcuts')}</h2>
                  <ShortcutSettings />
                </section>
              )}

              {activeSection === 'audio' && (
                <section id="settings-panel-audio" className="settings-panel" tabIndex={-1} aria-labelledby="settings-audio-heading">
                  <h2 id="settings-audio-heading">{t('音声', 'Audio')}</h2>
                  <div id="settings-devices" className="device-status-card">
                    <div><span>{t('自分のマイク', 'Your microphone')}</span><code>{deviceInfo.activeMicLabel ?? t('会議開始時に自動接続', 'Connects when the meeting starts')}</code><small>{micFollowing ? t('システム既定入力に追従中', 'Following the system default input') : t('利用可能なマイクへ自動追従します', 'Automatically follows an available microphone')}</small></div>
                    <div><span>{t('通訳音声の出力', 'Interpreted audio output')}</span><code className={deviceInfo.virtualMicLabel ? '' : 'device-missing'}>{deviceInfo.virtualMicLabel ?? t('未検出', 'Not detected')}</code><small>{t('AI音声を会議アプリへ届ける仮想マイクです', 'The virtual microphone that delivers interpreted speech to the meeting app')}</small></div>
                  </div>
                  <button
                    ref={diagnosticButtonRef}
                    type="button"
                    className="secondary settings-diagnostic"
                    onClick={() => void flushPending().then((ok) => { if (ok) onOpenGuide?.() })}
                  >{t('音声セットアップを診断…', 'Check audio setup…')}</button>
                </section>
              )}

              {activeSection === 'privacy' && (
                <section id="settings-panel-privacy" className="settings-panel" tabIndex={-1} aria-labelledby="settings-privacy-heading">
                  <h2 id="settings-privacy-heading">{t('保存とプライバシー', 'Storage & privacy')}</h2>
                  <h3>{t('このMacの会議履歴', 'Meeting history on this Mac')}</h3>
                  <p className="settings-section-lead">{localMeetingRetentionDisclosure(uiLanguage.language)}</p>
                  <p className="settings-inline-note">{t('音声の保護・削除や会議の削除は、履歴から行えます。', 'Use History to protect or delete audio, or delete a meeting.')}</p>
                  <div className="settings-field settings-field-inline">
                    <span>{t('議事録の保存先', 'Minutes folder')} <small>{t('未設定の場合は最初の書き出し時に選びます', 'If unset, you will choose it on the first export')}</small></span>
                    <span className="folder-picker"><code className="folder-path">{s.minutesFolder || t('未設定', 'Not set')}</code><button type="button" className="secondary" onClick={() => void window.cockpit?.chooseMinutesFolder().then((dir) => { if (dir) scheduleSave({ minutesFolder: dir }) })}>{t('選択…', 'Choose…')}</button></span>
                  </div>
                  <label className="privacy-toggle">
                    <input type="checkbox" checked={s.screenShareProtection} onChange={(event) => scheduleSave({ screenShareProtection: event.target.checked })} />
                    <span>{t('画面共有への映り込みを抑える', 'Reduce accidental screen sharing')} <small>{t('macOSへキャプチャ除外を要求しますが、共有方法やアプリによっては映る場合があります。共有開始前にプレビューで確認してください。', 'The app asks macOS to exclude this window, but some sharing methods may still capture it. Check the preview before sharing.')}</small></span>
                  </label>
                  <label className="privacy-toggle calendar-sync-setting">
                    <input type="checkbox" checked={s.calendarSync} onChange={(event) => {
                      // S73: ON は OS の許可に紐づける。拒否されたら設定は OFF のまま案内だけ出す
                      if (!event.target.checked) { setCalendarAccessDenied(false); setBackfill({ phase: 'idle' }); scheduleSave({ calendarSync: false }); return }
                      void window.cockpit?.requestCalendarAccess().then((result) => {
                        setCalendarAccessDenied(!result.granted)
                        if (result.granted) {
                          scheduleSave({ calendarSync: true })
                          void window.cockpit?.listCalendars?.().then(setWritableCalendars).catch(() => setWritableCalendars([]))
                          // S78-4: リンクするときに、どれが自分のカレンダーかを同じ欄で聞く
                          void loadMyCalendars()
                          // S73-7: 保存を待ってから、有効にする前の会議を遡って残すか聞く
                          void flushPending().then((saved) => { if (saved) void loadBackfill() })
                        }
                      })
                    }} />
                    <span>{t('会議をカレンダーに残す', 'Keep meetings in Calendar')} <small>{t('停止のたびに、macOSカレンダーの「自動通訳くん」カレンダーへ会議の時間帯と議事録を書き込みます。既存の予定は変更しません。カレンダーが同期するアカウント(iCloud/Google など)へも届きます。', 'Each time you stop, the meeting time and minutes are written to the "自動通訳くん" calendar in macOS Calendar. Existing events are never changed. The entry also reaches accounts your calendar syncs with (iCloud, Google, etc.).')}</small></span>
                  </label>
                  <div id="settings-calendar" className="settings-field my-calendars-setting" data-my-calendars-status={myCalendars?.status ?? 'loading'}>
                    <span>{t('自分のカレンダー', 'Your calendars')} <small>{t('会議の予定を読むのは、ここで選んだカレンダーだけです(同僚など他の人のカレンダーは読みません)。', 'Meeting events are read only from the calendars chosen here (never from other people\'s calendars, such as colleagues).')}</small></span>
                    {myCalendars && myCalendars.status !== 'ok' && myCalendars.authorization === 'fullAccess' && (
                      <p className="settings-inline-note" data-my-calendars-ask={myCalendars.status}>{myCalendars.status === 'stale'
                        ? t('前に選んだカレンダーが見つかりません。もう一度選んで「この選択で決定」を押してください。', 'The calendars you chose before are no longer found. Choose again and press "Use this selection".')
                        : t('どれがあなたのカレンダーか、まだ決まっていません。選んで「この選択で決定」を押すまで、予定は読みません。', 'Your calendars are not decided yet. Events are not read until you choose and press "Use this selection".')}</p>
                    )}
                    {myCalendars && <MyCalendarsPicker
                      view={myCalendars}
                      selected={myCalendarsDraft}
                      onChange={(ids) => {
                        setMyCalendarsDraft(ids)
                        // 決定済みなら変更はそのまま保存する。未設定・失効の間は「決定」を押すまで保存しない
                        if (myCalendars.status === 'ok') scheduleSave({ myCalendarIds: ids })
                      }}
                    />}
                    {myCalendars && myCalendars.status !== 'ok' && myCalendars.groups.length > 0 && (
                      <button type="button" onClick={() => {
                        scheduleSave({ myCalendarIds: myCalendarsDraft })
                        void flushPending().then((saved) => { if (saved) void loadMyCalendars() })
                      }}>{t('この選択で決定', 'Use this selection')}</button>
                    )}
                  </div>
                  <label className="settings-field calendar-target-setting">
                    <span>{t('書き込み先カレンダー', 'Calendar to write to')}</span>
                    <select
                      value={s.calendarTargetId ?? ''}
                      disabled={!s.calendarSync}
                      onChange={(event) => scheduleSave({ calendarTargetId: event.target.value || null })}
                    >
                      <option value="">{t('自動通訳くん(自動作成)', '自動通訳くん (created automatically)')}</option>
                      {s.calendarTargetId && !writableCalendars.some((calendar) => calendar.id === s.calendarTargetId) && (
                        <option value={s.calendarTargetId} disabled>{t('選択中のカレンダー(現在利用できません)', 'Selected calendar (currently unavailable)')}</option>
                      )}
                      {writableCalendars.map((calendar) => (
                        <option key={calendar.id} value={calendar.id}>{calendar.title} — {calendar.source}</option>
                      ))}
                    </select>
                  </label>
                  {s.calendarSync && backfill.phase === 'ask' && (
                    <div className="settings-inline-note calendar-backfill" data-calendar-backfill="ask">
                      <p>{t(
                        'カレンダーにまだ無い直近30日の会議が {count} 件あります。残す会議を選んでください(暫定の予定として書き込みます)。',
                        '{count} meetings from the last 30 days are not in your calendar yet. Choose which to keep (they are written as provisional events).',
                        { count: String(backfill.candidates.length) }
                      )}</p>
                      <ul className="calendar-backfill-list">{backfill.candidates.map((candidate) => (
                        <li key={candidate.stamp}><label>
                          <input
                            type="checkbox"
                            checked={backfill.selected.includes(candidate.stamp)}
                            onChange={(event) => setBackfill({
                              ...backfill,
                              selected: event.target.checked
                                ? [...backfill.selected, candidate.stamp]
                                : backfill.selected.filter(stamp => stamp !== candidate.stamp)
                            })}
                          />
                          {' '}{new Date(candidate.startMs).toLocaleString(undefined, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} {candidate.title}
                        </label></li>
                      ))}</ul>
                      <button type="button" disabled={backfill.selected.length === 0} onClick={() => void runBackfill(backfill.selected)}>{t('選んだ {count} 件を残す', 'Keep {count} selected', { count: String(backfill.selected.length) })}</button>
                      {' '}
                      <button type="button" className="link" onClick={() => setBackfill({ phase: 'idle' })}>{t('今はしない', 'Not now')}</button>
                    </div>
                  )}
                  {s.calendarSync && backfill.phase === 'running' && <p className="settings-inline-note" data-calendar-backfill="running">{t('過去の会議をカレンダーへ書き込んでいます…', 'Writing past meetings to Calendar…')}</p>}
                  {s.calendarSync && backfill.phase === 'done' && (
                    <p className="settings-inline-note" data-calendar-backfill="done">
                      {t('{written} 件をカレンダーに残しました。', 'Kept {written} meetings in Calendar.', { written: String(backfill.written) })}
                      {backfill.failed > 0 && ' ' + t('{failed} 件は書き込めませんでした: {reason}', '{failed} could not be written: {reason}', { failed: String(backfill.failed), reason: backfill.message ?? '' })}
                    </p>
                  )}
                  {calendarAccessDenied && <p className="settings-inline-note" data-calendar-access="denied">{t('カレンダーへのアクセスが許可されていません。システム設定 > プライバシーとセキュリティ > カレンダー で許可してください。', 'Calendar access is not allowed. Allow it in System Settings > Privacy & Security > Calendars.')} <button type="button" className="link" onClick={() => void window.cockpit?.openPrivacySettings('calendars')}>{t('権限設定を開く…', 'Open permission settings…')}</button></p>}
                </section>
              )}

              {activeSection === 'account' && (
                <section id="settings-panel-account" className="settings-panel" tabIndex={-1} aria-labelledby="settings-account-heading">
                  <h2 id="settings-account-heading">{t('アカウント', 'Account')}</h2>
                  <EditionCredentialSettings
                    hasOpenaiKey={s.hasOpenaiKey}
                    draft={openaiKeyDraft}
                    onDraftChange={setOpenaiKeyDraft}
                    onSaveCredential={() => void saveCredential(openaiKeyDraft.trim())}
                    onClearCredential={() => void saveCredential('')}
                    savingCredential={saveState === 'saving'}
                    onAccountStateChanged={onAccountStateChanged}
                    focusConsent={focusSection === 'consent'}
                  />
                  {!dedicatedBilling && onOpenPowerUp && <div className="billing-entry" data-settings-entry="power-up">
                    <div><strong>{t(...pricingView.sidebarFoot.action)}</strong>{pricingView.doorB.kind === 'power_up' && <span className="billing-summary">{t('月額500円', '¥500 / month')}</span>}<small>{t('会うほど良くなる: 関係先の用語集と議事録の仕上げ・カレンダー連携が使えます', 'Gets better with every meeting: Use relationship glossaries, finish minutes, and connect them to your calendar.')}</small></div>
                    <button type="button" className="secondary" onClick={onOpenPowerUp}>{t('詳しく', 'Details')}</button>
                  </div>}
                  {onOpenTipJar && <div className="billing-entry" data-settings-entry="tip">
                    <div><strong>{t('投げ銭', 'Tip jar')}</strong><span className="billing-summary">{t('300円から', 'From ¥300')}</span></div>
                    <button type="button" className="secondary" onClick={onOpenTipJar}>{t('投げ銭する', 'Tip')}</button>
                  </div>}
                  <div className="billing-entry">
                    <div>
                      <strong>{dedicatedBilling ? t('料金と利用状況', 'Plans & usage') : t('Boostチケット', 'Boost tickets')}</strong>
                    </div>
                    <button ref={billingButtonRef} type="button" className="primary" onClick={() => void flushPending().then((ok) => { if (ok) onOpenBilling() })}>{dedicatedBilling ? t('料金と利用状況', 'Plans & usage') : t('チケットを買う…', 'Buy tickets…')}</button>
                  </div>
                </section>
              )}
            </main>
          </div>
        )}

        <footer className="settings-modal-footer" aria-live="polite">
          <span className={`settings-save-state is-${saveState}`}>
            {saveState === 'saving' ? t('保存中…', 'Saving…') : saveState === 'saved' ? t('保存済み', 'Saved') : saveState === 'error' ? t('設定を保存できませんでした。', 'Could not save settings.') : ''}
          </span>
          {saveState === 'error' && <button type="button" className="secondary" onClick={() => void flushPending()}>{t('保存を再試行', 'Retry save')}</button>}
        </footer>
      </div>
    </div>
  )
}
