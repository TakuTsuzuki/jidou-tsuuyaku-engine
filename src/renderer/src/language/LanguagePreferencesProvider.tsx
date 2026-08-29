import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import { SELECTABLE_LANGUAGE_IDS } from '@shared/coreLanguages'
import { IPC } from '@shared/ipc'
import type {
  LanguagePreferencesCommand,
  LanguagePreferencesCommandResult,
  LanguagePreferencesSnapshot
} from '@shared/languagePreferences'

const INITIAL_SNAPSHOT: LanguagePreferencesSnapshot = {
  hydration: 'loading',
  preferences: {
    schemaVersion: 2,
    revision: 0,
    selfLanguage: 'en',
    otherLanguage: null,
    selfLanguageSource: 'system',
    v1MtimeAtMigration: null
  },
  selectableLanguages: SELECTABLE_LANGUAGE_IDS,
  pending: true,
  issue: 'none'
}

interface LanguagePreferencesContextValue {
  readonly snapshot: LanguagePreferencesSnapshot
  command(command: LanguagePreferencesCommand): Promise<LanguagePreferencesCommandResult>
}

const LanguagePreferencesContext = createContext<LanguagePreferencesContextValue | null>(null)

/** Main owns the revision. Late initial reads and command replies must never roll the UI back. */
export function acceptMonotonicLanguageSnapshot(
  current: LanguagePreferencesSnapshot,
  candidate: LanguagePreferencesSnapshot
): LanguagePreferencesSnapshot {
  return candidate.preferences.revision < current.preferences.revision ? current : candidate
}

export function useLanguagePreferences(): LanguagePreferencesContextValue {
  const value = useContext(LanguagePreferencesContext)
  if (!value) throw new Error('LanguagePreferencesProvider is missing')
  return value
}

export function LanguagePreferencesProvider({
  children
}: {
  children: React.ReactNode
}): React.JSX.Element {
  const [snapshot, setSnapshot] = useState<LanguagePreferencesSnapshot>(INITIAL_SNAPSHOT)

  useEffect(() => {
    let alive = true
    const off = window.cockpit?.on(IPC.M2R.LANGUAGE_PREFERENCES_SNAPSHOT, (next) => {
      if (alive) setSnapshot((current) =>
        acceptMonotonicLanguageSnapshot(current, next as LanguagePreferencesSnapshot)
      )
    })
    void window.cockpit?.languagePreferencesSnapshot().then((result) => {
      if (!alive) return
      if (result.ok) {
        setSnapshot((current) => acceptMonotonicLanguageSnapshot(current, result.snapshot))
        return
      }
      setSnapshot((current) => current.hydration === 'ready'
        ? current
        : { ...current, hydration: 'read_error', pending: false })
    })
    return () => {
      alive = false
      off?.()
    }
  }, [])

  const value = useMemo<LanguagePreferencesContextValue>(() => ({
    snapshot,
    command: async (command) => {
      const result = await window.cockpit?.languagePreferencesCommand(command)
      if (!result) return { ok: false, reason: 'deadline_exceeded', snapshot }
      if (result.snapshot) setSnapshot((current) =>
        acceptMonotonicLanguageSnapshot(current, result.snapshot!)
      )
      return result
    }
  }), [snapshot])

  return (
    <LanguagePreferencesContext.Provider value={value}>
      {children}
    </LanguagePreferencesContext.Provider>
  )
}
