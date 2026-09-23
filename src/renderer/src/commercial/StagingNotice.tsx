import { useEffect, useState } from 'react'
import { useUiLanguage } from '../language/UiLanguageProvider'

/** Projects only the main-owned environment, never sign-in or quota. */
export function CommercialStagingNotice({ environment }: { environment: string | undefined }): React.JSX.Element | null {
  const { text: t } = useUiLanguage()
  return environment === 'staging' ? <p className="settings-note" role="note"><strong>{t(
    'テスト環境（実際の請求は発生しません）', 'Test environment (no real charges)'
  )}</strong></p> : null
}

/** Billing has no auth snapshot; settings reuse their existing snapshot instead. */
export function CommercialBillingStagingNotice(): React.JSX.Element {
  const [environment, setEnvironment] = useState<string>()
  useEffect(() => {
    let active = true
    void Promise.resolve().then(() => window.cockpit?.commercialAuth()).then(value => {
      const result = value as { ok: boolean; value?: { environment?: string } } | undefined
      if (active && result?.ok) setEnvironment(result.value?.environment)
    }).catch(() => undefined)
    return () => { active = false }
  }, [])
  return <CommercialStagingNotice environment={environment} />
}
