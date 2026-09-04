import { useEffect, useMemo, useRef, useState } from 'react'
import { captionItems } from '@shared/captionRail'
import { IPC } from '@shared/ipc'
import type { AppStatus, Lang, TranscriptSegment, TranslationUpdate } from '@shared/types'
import type { LanguagePreferencesSnapshot } from '@shared/languagePreferences'
import {
  applyTranslationUpdate,
  transcriptAfterListeningChange,
  upsertTranscriptSegment
} from '@shared/transcriptTimeline'
import { toWireV1 } from '@shared/generated/languageCapabilities'
import { isSelectableLanguageId } from '@shared/coreLanguages'
import { useUiLanguage } from '../language/UiLanguageProvider'

const FOLLOW_THRESHOLD_PX = 36

export function CaptionRail(): React.JSX.Element {
  const uiLanguage = useUiLanguage()
  const t = uiLanguage.text
  const [segments, setSegments] = useState<TranscriptSegment[]>([])
  const [status, setStatus] = useState<AppStatus | null>(null)
  const [preferences, setPreferences] = useState<LanguagePreferencesSnapshot | null>(null)
  const [following, setFollowing] = useState(true)
  const [unseen, setUnseen] = useState(0)
  const scrollRef = useRef<HTMLDivElement>(null)
  const previousListening = useRef(false)
  const statusPushSeen = useRef(false)
  const followingRef = useRef(true)
  const knownSegmentIds = useRef(new Set<string>())
  followingRef.current = following

  useEffect(() => {
    let alive = true
    const bridge = window.captionRail
    const offs = [
      bridge?.on(IPC.M2R.TRANSCRIPT, (value) => {
        if (!alive) return
        const segment = value as TranscriptSegment
        const isNew = !knownSegmentIds.current.has(segment.id)
        knownSegmentIds.current.add(segment.id)
        setSegments((current) => upsertTranscriptSegment(current, segment))
        if (isNew && !followingRef.current) setUnseen((count) => count + 1)
      }),
      bridge?.on(IPC.M2R.TRANSCRIPT_REMOVE, (value) => {
        const id = (value as { id?: unknown })?.id
        if (alive && typeof id === 'string') setSegments((current) => current.filter((item) => item.id !== id))
      }),
      bridge?.on(IPC.M2R.TRANSLATION, (value) => {
        if (alive) setSegments((current) => applyTranslationUpdate(current, value as TranslationUpdate))
      }),
      bridge?.on(IPC.M2R.STATUS, (value) => {
        if (!alive) return
        statusPushSeen.current = true
        const next = value as AppStatus
        setSegments((current) => transcriptAfterListeningChange(
          current,
          previousListening.current,
          next.listening
        ))
        if (!previousListening.current && next.listening) knownSegmentIds.current.clear()
        previousListening.current = next.listening
        setStatus(next)
      }),
      bridge?.on(IPC.M2R.LANGUAGE_PREFERENCES_SNAPSHOT, (value) => {
        if (!alive) return
        const next = value as LanguagePreferencesSnapshot
        setPreferences((current) => !current || next.preferences.revision >= current.preferences.revision
          ? next
          : current)
      })
    ]
    void bridge?.getTranscript().then((value) => {
      if (!alive) return
      for (const segment of value) knownSegmentIds.current.add(segment.id)
      setSegments((current) => value.reduce(upsertTranscriptSegment, current))
    })
    void bridge?.getStatus().then((value) => {
      // The pull closes the subscription-before-snapshot gap. It must not
      // overwrite a newer push that arrived while the request was in flight.
      if (!alive || statusPushSeen.current) return
      previousListening.current = value.listening
      setStatus(value)
    })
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
  }, [])

  const myLanguage: Lang = useMemo(() => {
    const selected = preferences?.preferences.selfLanguage
    return selected && isSelectableLanguageId(selected) ? toWireV1(selected) : 'ja'
  }, [preferences])
  const items = useMemo(
    () => captionItems(segments, myLanguage, uiLanguage.language),
    [segments, myLanguage, uiLanguage.language]
  )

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
            <p>{status?.listening ? t('相手の発話を待っています', 'Waiting for the other participant to speak') : t('ショートカットで聞き取りを開始', 'Start listening with the shortcut')}</p>
            <span>⌃⌥Space</span>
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
          {t(`新しい発話 ${unseen}件 · 最新へ`, `${unseen} new ${unseen === 1 ? 'utterance' : 'utterances'} · Jump to latest`)}
        </button>
      )}
    </main>
  )
}
