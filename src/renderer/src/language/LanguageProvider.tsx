import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { IPC } from '@shared/ipc'
import type {
  LanguageCatalog,
  LanguageCommand,
  LanguageControllerSnapshot,
  LanguageProfileV1
} from '@shared/languageProfile'
import { LanguageSetupDraftCoordinator } from './LanguageSetupDraftCoordinator'

interface LanguageContextValue {
  readonly catalog: LanguageCatalog
  readonly snapshot: LanguageControllerSnapshot & { readonly hydration: 'ready'; readonly profile: LanguageProfileV1 }
  command(command: LanguageCommand): Promise<unknown>
}

const LanguageContext = createContext<LanguageContextValue | null>(null)

export function useLanguage(): LanguageContextValue {
  const value = useContext(LanguageContext)
  if (!value) throw new Error('LanguageProvider is not ready')
  return value
}

export function useOptionalLanguage(): LanguageContextValue | null {
  return useContext(LanguageContext)
}

export function LanguageProvider({ children }: { children: React.ReactNode }): React.JSX.Element {
  const [catalog, setCatalog] = useState<LanguageCatalog | null>(null)
  const [snapshot, setSnapshot] = useState<LanguageControllerSnapshot | null>(null)
  const coordinatorRef = useRef<LanguageSetupDraftCoordinator | null>(null)

  useEffect(() => {
    let alive = true
    const off = window.cockpit?.on(IPC.M2R.LANGUAGE_SNAPSHOT, (next) => {
      if (alive) setSnapshot(next as LanguageControllerSnapshot)
    })
    const offClose = window.cockpit?.on(IPC.M2R.LANGUAGE_CLOSE_REQUEST, () => {
      void coordinatorRef.current?.requestClose().then((flushed) =>
        window.cockpit?.languageCloseReady(flushed)
      )
    })
    const offQuit = window.cockpit?.on(IPC.M2R.LANGUAGE_QUIT_REQUEST, (payload) => {
      const deadlineMs = Math.max(
        0,
        Math.min(8_000, Number((payload as { deadlineMs?: unknown } | undefined)?.deadlineMs) || 0)
      )
      const request = coordinatorRef.current
        ? coordinatorRef.current.requestQuit({ deadlineMs })
        : Promise.resolve(true)
      void request.then((flushed) => window.cockpit?.languageQuitReady(flushed))
    })
    void Promise.all([window.cockpit?.languageCatalog(), window.cockpit?.languageSnapshot()]).then(
      ([nextCatalog, nextSnapshot]) => {
        if (!alive) return
        if (nextCatalog) setCatalog(nextCatalog)
        if (nextSnapshot) setSnapshot(nextSnapshot)
      }
    )
    return () => {
      alive = false
      off?.()
      offClose?.()
      offQuit?.()
    }
  }, [])

  const setupProgressRevision =
    snapshot?.hydration === 'needs_setup' ? (snapshot.setupProgressRevision ?? 0) : null
  const coordinator = useMemo(() => {
    if (!window.cockpit?.languageSetupLifecycle) return null
    if (setupProgressRevision === null) return null
    return new LanguageSetupDraftCoordinator(
      {
        save: (command) => window.cockpit!.languageSetupLifecycle(command),
        flush: (command) => window.cockpit!.languageSetupLifecycle(command)
      },
      () => undefined,
      setupProgressRevision
    )
  }, [setupProgressRevision])
  coordinatorRef.current = coordinator

  // Phase 4 / CORE-2: legacy language hydration is advisory. It must never
  // replace or hide the cockpit and therefore can never block recording Start.
  if (!catalog || !snapshot) return <>{children}</>
  if (snapshot.hydration !== 'ready' || !snapshot.profile) {
    return <>{children}</>
  }
  const ready = snapshot as LanguageControllerSnapshot & { hydration: 'ready'; profile: LanguageProfileV1 }
  return (
    <LanguageContext.Provider
      value={{
        catalog,
        snapshot: ready,
        command: async (command) => {
          if (!window.cockpit?.languageCommand) throw new Error('language_ipc_unavailable')
          return window.cockpit.languageCommand(command)
        }
      }}
    >
      {children}
    </LanguageContext.Provider>
  )
}
