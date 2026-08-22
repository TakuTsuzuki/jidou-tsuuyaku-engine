import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { IPC } from '@shared/ipc'
import type {
  LanguageCatalog,
  LanguageCommand,
  LanguageControllerSnapshot,
  LanguageProfileDraft,
  LanguageProfileV1
} from '@shared/languageProfile'
import { LanguageHydrationRoute, type LanguageHydrationViewState } from '../components/language/LanguageHydrationRoute'
import { LanguageSetupRoute } from '../components/language/LanguageSetupRoute'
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
  const [setupSaveError, setSetupSaveError] = useState<string | null>(null)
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
      () => setSetupSaveError('言語設定を保存できませんでした。入力内容は保持されています。もう一度お試しください。'),
      setupProgressRevision
    )
  }, [setupProgressRevision])
  coordinatorRef.current = coordinator

  if (!catalog || !snapshot || snapshot.hydration === 'loading') {
    return <LanguageHydrationRoute state={{ kind: 'loading' }} onRetry={() => {}} onUpdate={() => window.cockpit?.languageUpdateCheck() ?? Promise.resolve({ kind: 'unavailable', reason: 'updater_not_configured' })} onReset={() => {}} onExit={() => window.close()} />
  }
  if (snapshot.hydration === 'error') {
    const issue = snapshot.issue as { kind?: string; rawSha256?: string } | undefined
    const knownKinds: LanguageHydrationViewState['kind'][] = [
      'read_error',
      'future_version',
      'catalog_update_required',
      'catalog_integrity_error',
      'catalog_policy_blocked',
      'setup_progress_corrupt',
      'setup_progress_future_version'
    ]
    const kind = knownKinds.includes(issue?.kind as LanguageHydrationViewState['kind'])
      ? (issue?.kind as LanguageHydrationViewState['kind'])
      : 'read_error'
    return (
      <LanguageHydrationRoute
        state={{ kind } as LanguageHydrationViewState}
        onRetry={() => {
          void window.cockpit?.languageSetupLifecycle({
            kind: 'retry_language_hydrate',
            failedHydrateGeneration: snapshot.hydrateGeneration
          })
        }}
        onUpdate={() => window.cockpit?.languageUpdateCheck() ?? Promise.resolve({ kind: 'unavailable', reason: 'updater_not_configured' })}
        onReset={() => {
          if (issue?.rawSha256) void window.cockpit?.languageSetupReset(issue.rawSha256)
        }}
        onExit={() => window.close()}
      />
    )
  }
  if (snapshot.hydration === 'needs_setup' && snapshot.draft) {
    return (
      <LanguageSetupRoute
        catalog={catalog}
        initialDraft={snapshot.draft}
        externalError={setupSaveError}
        onProgress={(draft: LanguageProfileDraft, currentStep) => {
          setSetupSaveError(null)
          coordinatorRef.current?.queue(draft, currentStep)
        }}
        onComplete={async (profile) => {
          const result = await window.cockpit?.languageCommand({ kind: 'complete_setup', expectedSnapshotRevision: snapshot.snapshotRevision, profile })
          const next = result as LanguageControllerSnapshot | undefined
          if (next?.hydration) setSnapshot(next)
        }}
      />
    )
  }
  if (snapshot.hydration !== 'ready' || !snapshot.profile) {
    return <LanguageHydrationRoute state={{ kind: 'read_error' }} onRetry={() => {}} onUpdate={() => window.cockpit?.languageUpdateCheck() ?? Promise.resolve({ kind: 'unavailable', reason: 'updater_not_configured' })} onReset={() => {}} onExit={() => window.close()} />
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
