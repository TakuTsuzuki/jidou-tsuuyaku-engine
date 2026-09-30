import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { captionItems } from '@shared/captionRail'
import { IPC } from '@shared/ipc'
import type { AppStatus, Lang } from '@shared/types'
import type { LanguagePreferencesSnapshot } from '@shared/languagePreferences'
import { TranscriptState } from '../transcriptState'
import { connectTranscript } from '../transcriptConnection'
import { listenLanguagePair } from '@shared/languagePreferences'
import { useUiLanguage } from '../language/UiLanguageProvider'
import type { ShortcutSnapshot } from '@shared/shortcuts'
import { localizedShortcutLabel } from '../settings/shortcutLabel'

const FOLLOW_THRESHOLD_PX = 36

export function CaptionRail(): React.JSX.Element {
  const uiLanguage = useUiLanguage()
  const t = uiLanguage.text
  const [transcript] = useState(() => new TranscriptState())
  const segments = useSyncExternalStore(transcript.subscribe, transcript.getSnapshot)
  const [status, setStatus] = useState<AppStatus | null>(null)
  const [preferences, setPreferences] = useState<LanguagePreferencesSnapshot | null>(null)
  const [shortcuts, setShortcuts] = useState<ShortcutSnapshot | null>(null)
  const [following, setFollowing] = useState(true)
  const [unseen, setUnseen] = useState(0)
  const scrollRef = useRef<HTMLDivElement>(null)
  const followingRef = useRef(true)
  followingRef.current = following

  useEffect(() => {
    let alive = true
    let shortcutPush = false
    const bridge = window.captionRail
    const offs = [
      bridge?.on(IPC.M2R.SHORTCUTS_CHANGED, value => { shortcutPush = true; if (alive) setShortcuts(value as ShortcutSnapshot) }),
      bridge ? connectTranscript(transcript, bridge, {
        onStatus: setStatus,
        onSegment: (_segment, isNew) => {
          if (isNew && !followingRef.current) setUnseen(count => count + 1)
        },
        onReset: () => setUnseen(0)
      }) : undefined,
      bridge?.on(IPC.M2R.LANGUAGE_PREFERENCES_SNAPSHOT, (value) => {
        if (!alive) return
        const next = value as LanguagePreferencesSnapshot
        setPreferences((current) => !current || next.preferences.revision >= current.preferences.revision
          ? next
          : current)
      })
    ]
    void bridge?.getShortcuts?.().then(value => { if (alive && !shortcutPush) setShortcuts(value) }).catch(() => {})
    void bridge?.languagePreferencesSnapshot().then((result) => {
      if (alive && result.ok) {
        setPreferences((current) => !current || result.snapshot.preferences.revision >= current.preferences.revision
          ? result.snapshot
          : current)
      }
    })
    return () => {
      alive = false
      for (const off of offs) off?.()
    }
  }, [transcript])

  // D-3: main・発言ログと同じ規則(listenLanguagePair)。読込前は既定の組
  const myLanguage: Lang = useMemo(
    () => preferences ? listenLanguagePair(preferences).myLang : listenLanguagePair({ hydration: 'loading', preferences: { selfLanguage: 'en', otherLanguage: null } }).myLang,
    [preferences]
  )
  const items = useMemo(
    () => captionItems(segments, myLanguage, uiLanguage.language),
    [segments, myLanguage, uiLanguage.language]
  )
  const meetingShortcut = shortcuts?.availability.meeting === 'ready' ? shortcuts.bindings.meeting : null

  useEffect(() => {
    if (!following) return
    const element = scrollRef.current
    if (element) element.scrollTop = element.scrollHeight
    setUnseen(0)
  }, [items, following])

  const resumeFollowing = (): void => {
    setFollowing(true)
    setUnseen(0)
    requestAnimationFrame(() => {
      const element = scrollRef.current
      if (element) element.scrollTop = element.scrollHeight
    })
  }

  return (
    <main className="caption-rail-shell" data-surface="caption-rail">
      <header className="caption-rail-toolbar">
        <div className={`caption-rail-state ${status?.listening ? 'is-live' : ''}`} aria-live="polite">
          <span className="caption-rail-state-dot" aria-hidden="true" />
          {status?.listening ? t('聞き取り中', 'Listening') : t('待機中', 'Standby')}
        </div>
        <div className="caption-rail-actions">
          <button type="button" onClick={() => void window.captionRail?.captionOpenMain()} title={t('本体ウィンドウを開く', 'Open main window')}>{t('本体', 'Main')}</button>
          <button type="button" onClick={() => void window.captionRail?.captionClose()} aria-label={t('字幕ウィンドウを閉じる', 'Close captions window')}>×</button>
        </div>
      </header>

      <div
        ref={scrollRef}
        className="caption-rail-history"
        onScroll={(event) => {
          const element = event.currentTarget
          const atBottom = element.scrollHeight - element.scrollTop - element.clientHeight <= FOLLOW_THRESHOLD_PX
          setFollowing(atBottom)
          if (atBottom) setUnseen(0)
        }}
      >
        {items.length === 0 ? (
          <div className="caption-rail-empty">
            <p>{status?.listening ? t('相手の発話を待っています', 'Waiting for the other participant to speak') : meetingShortcut ? t('ショートカットで聞き取りを開始', 'Start listening with the shortcut') : t('本体から会議を開始してください。', 'Start a meeting in the main window.')}</p>
            {!status?.listening && meetingShortcut && <span dir="auto">{localizedShortcutLabel(meetingShortcut, t)}</span>}
          </div>
        ) : items.map((item) => (
          <article className={`caption-turn ${item.final ? '' : 'is-partial'}`} key={item.id}>
            <div className="caption-turn-meta">{item.speakerLabel}</div>
            <p className="caption-turn-primary" lang={item.primaryLanguage ?? undefined} dir="auto">{item.primary}</p>
            {item.original && (
              <p className="caption-turn-original" lang={item.originalLanguage ?? undefined} dir="auto">{item.original}</p>
            )}
          </article>
        ))}
      </div>

      {!following && unseen > 0 && (
        <button className="caption-follow-button" type="button" onClick={resumeFollowing}>
          {t("新しい発話 {0}件 · 最新へ", "{0} new · Jump to latest", { 0: unseen })}
        </button>
      )}
    </main>
  )
}
