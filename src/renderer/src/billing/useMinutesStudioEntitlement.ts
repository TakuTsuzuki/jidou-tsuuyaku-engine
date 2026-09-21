import { useCallback, useEffect, useRef, useState } from 'react'
import { minutesStudioEnabled } from '@shared/entitlements'
import { createEditionBillingGateway } from '@edition/renderer'
import { readPaidFacts } from '../onedari/host'

export interface MinutesStudioEntitlement {
  enabled: boolean
  refresh: () => Promise<void>
}

export function useMinutesStudioEntitlement(): MinutesStudioEntitlement {
  const [edition] = useState(() => createEditionBillingGateway().kind)
  const [commercialPlan, setCommercialPlan] = useState<string | null>(null)
  const [, rerender] = useState(0)
  const generation = useRef(0)

  const refresh = useCallback(async (): Promise<void> => {
    if (edition === 'personal') { rerender(value => value + 1); return }
    const request = ++generation.current
    try {
      const result = await window.cockpit?.commercialAuth?.()
      const auth = result as { ok?: boolean; value?: { signedIn?: boolean; profile?: { plan?: string | null } } } | undefined
      if (request === generation.current) {
        setCommercialPlan(auth?.ok && auth.value?.signedIn ? auth.value.profile?.plan ?? null : null)
      }
    } catch {
      if (request === generation.current) setCommercialPlan(null)
    }
  }, [edition])

  useEffect(() => {
    void refresh()
    if (edition !== 'personal') return () => { generation.current += 1 }
    const changed = (): void => { void refresh() }
    window.addEventListener('storage', changed)
    return () => window.removeEventListener('storage', changed)
  }, [edition, refresh])

  return {
    enabled: minutesStudioEnabled({ edition, monthlyActive: readPaidFacts().monthlyActive, commercialPlan }),
    refresh
  }
}
