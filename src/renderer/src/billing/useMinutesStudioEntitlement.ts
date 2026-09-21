import { useEffect, useState } from 'react'
import { minutesStudioEnabled } from '@shared/entitlements'
import { createEditionBillingGateway } from '@edition/renderer'
import { readPaidFacts } from '../onedari/host'

export function useMinutesStudioEntitlement(): boolean {
  const [edition] = useState(() => createEditionBillingGateway().kind)
  const [commercialPlan, setCommercialPlan] = useState<string | null>(null)

  useEffect(() => {
    if (edition !== 'commercial') return
    let current = true
    void window.cockpit?.commercialAuth?.().then((result) => {
      const auth = result as { ok?: boolean; value?: { signedIn?: boolean; profile?: { plan?: string | null } } } | undefined
      if (current) setCommercialPlan(auth?.ok && auth.value?.signedIn ? auth.value.profile?.plan ?? null : null)
    }).catch(() => undefined)
    return () => { current = false }
  }, [edition])

  return minutesStudioEnabled({ edition, monthlyActive: readPaidFacts().monthlyActive, commercialPlan })
}
