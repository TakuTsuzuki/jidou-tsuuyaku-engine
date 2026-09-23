import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readCompositionRoot } from './helpers/compositionRoot'

const root = resolve(__dirname, '..')
const read = (path: string): string => readFileSync(resolve(root, path), 'utf8')

describe('SEC-5 / T103 billing capability and DTO boundary', () => {
  it('Personal preload graph has typed local legal intentだけでCommercial auth/billing/purchase channelを持たない', () => {
    const common = read('src/preload/index.ts')
    const personal = read('src/preload/personal/edition.ts')
    expect(common).not.toMatch(/COMMERCIAL_|commercialBilling|commercialAuth|commercialQuota/u)
    expect(personal).toContain('PERSONAL_BILLING_LEGAL_OPEN')
    expect(personal).not.toMatch(/COMMERCIAL_|commercial:|https?:|href/u)
    expect(read('electron.vite.config.ts')).toContain("'@edition/preload'")
    expect(read('electron.vite.config.ts')).toContain("editionBundleGuard('preload', edition)")
  })

  it('renderer billing source has no checkout URL, bearer token, idempotency key, or raw provider payload', () => {
    const renderer = [
      'src/renderer/src/billing/types.ts',
      'src/renderer/src/billing/reducer.ts',
      'src/renderer/src/billing/AccountBillingSurface.tsx',
      'src/renderer/src/commercial/billing.ts'
    ].map(read).join('\n')
    expect(renderer).not.toMatch(/checkout_url|Idempotency-Key|Authorization|access_token|refresh_token/u)
    const publicState = read('src/main/commercial/billing/purchaseCoordinator.ts')
      .match(/interface PurchasePublicState \{([\s\S]*?)\n\}/u)?.[1]
    expect(publicState, 'PurchasePublicState interface').toBeTruthy()
    expect(publicState).not.toMatch(/checkoutUrl|checkout_url|idempotency|token|url:/iu)
  })

  it('active OpenAPI v0.5 keeps session catalog identity out of the HTTP request contract', () => {
    const openapi = read('../server/docs/contracts/openapi.yaml')
    expect(openapi).toContain('version: 0.5.0')
    const request = openapi.match(/StartSessionRequest:\n([\s\S]*?)(?=\n    [A-Z][A-Za-z0-9]+:)/u)?.[1]
    expect(request, 'StartSessionRequest schema').toBeTruthy()
    expect(request).not.toContain('catalog_revision')
  })

  it('billing returnはrootのpurchase/returnだけを許可しauth callbackと分離する', () => {
    const edition = read('src/main/commercial/edition.ts')
    expect(edition).toContain("parsed.host === 'purchase'")
    expect(edition).toContain("parsed.pathname === '/return'")
    expect(edition).not.toContain("parsed.host === 'billing'")
    expect(read('../server/packages/core/src/legal/documents.ts')).toContain('jidotsuyaku://purchase/return')
  })

  it('boot/account bindとwindow/app focusがbrowserを開かずpurchase recoveryへ接続される', () => {
    const main = readCompositionRoot()
    const edition = read('src/main/commercial/edition.ts')
    expect(edition).toContain('recoverPurchase')
    expect(main).toContain('recoverPurchase')
    const cockpitOwner = main.slice(main.indexOf('function createCockpit'), main.indexOf('function readCaptionBounds'))
    expect(cockpitOwner).toMatch(/window\.on\('focus'[\s\S]*?recoverPurchaseSingleFlight\(\)/u)
    expect(edition.match(/openExternal/g)?.length ?? 0).toBeGreaterThan(0)
  })

  it('credited wakeはrelay accessorでなくLanguageController owner snapshotを使う', () => {
    const edition = read('src/main/commercial/edition.ts')
    expect(edition).toContain('currentLanguageCloudAttempt')
    expect(edition).not.toContain('currentCloudAttempt: () => relay.currentCloudAttempt()')
  })

  it('sheet幅/backdrop/OS通知はroot UX境界を実装する', () => {
    const style = read('src/renderer/src/style.css')
    const app = read('src/renderer/src/App.tsx')
    const main = readCompositionRoot()
    expect(style).toContain('width: 420px')
    expect(style).toContain('max-width: min(480px, 100%)')
    expect(style).toContain('width: min(92vw, 480px)')
    expect(app).toContain('event.target === event.currentTarget')
    expect(main).toContain("showBillingNotification('exhausted', event.reason)")
    expect(main).toContain('commercialEdition?.onRelayUiEvent?.(event)')
    expect(main).toContain("showBillingNotification('warning-10')")
    expect(main).toContain('BillingNotificationDedupeStore')
    expect(main).toContain('currentCloudAttempt()?.activeEpoch ?? null')
    expect(main).not.toContain('!meetingId || !cloudGeneration')
    expect(main).toContain('meetingId, cloudGeneration, eventKind: kind')
  })

  it('Commercialはboot/account bind/meeting startでvalidated quotaをhydrateしrendererへpushする', () => {
    const edition = read('src/main/commercial/edition.ts')
    const main = readCompositionRoot()
    expect(edition).toContain('refreshAndPublishQuota')
    expect(edition).toMatch(/recoverPurchase[\s\S]*refreshAndPublishQuota/u)
    expect(edition).toMatch(/COMMERCIAL_ACCOUNT_REFRESH[\s\S]*refreshAndPublishQuota/u)
    const startHandler = main.slice(main.indexOf('const startListening'), main.indexOf('export async function setRecording'))
    expect(startHandler).not.toContain('recoverPurchaseSingleFlight')
    expect(main).toMatch(/createListeningRecoverySubscription\(\s*recoverPurchaseSingleFlight[\s\S]*onListeningChange[\s\S]*?recoverPurchaseOnListening\(listening\)/u)
  })
})
