import { ProfileMeters } from '../billing/PricingModelProvider'
import type { EditionCredentialSettingsProps } from '../edition/types'
import type { EditionAccountEntryProps, EditionHeaderStatusProps } from '../edition/types'
import type { EditionBillingGateway } from '../edition/types'
import { createPersonalBillingGateway, personalPriceSnapshot } from './billing'
import { createPersonalPurchaseAction } from '../billing/format'
import personalPresentation from '../../../shared/billing/personal-billing-presentation.json'
import { parsePersonalBillingPresentation } from './billing'
import { useUiLanguage } from '../language/UiLanguageProvider'

/** P-09 marker scanned by preflight:dist for Commercial BYOK UI leakage. */
export const EDITION_BUNDLE_MARKER = 'jido-personal-byok-settings'

export function EditionCredentialSettings({
  hasOpenaiKey,
  draft,
  onDraftChange,
  onSaveCredential,
  onClearCredential,
  savingCredential
}: EditionCredentialSettingsProps): React.JSX.Element {
  const { text: t } = useUiLanguage()
  return (
    <section data-edition-marker={EDITION_BUNDLE_MARKER}>
      <ProfileMeters />
      <h4 id="settings-apiKey">{t('APIキー', 'API key')}</h4>
      <label className="settings-row">
        <span>
          OpenAI
          <small>{t('翻訳・議事録の強化と同時通訳に使います。端末内の処理は設定なしで使えます。', 'Enables enhanced translation, meeting notes, and simultaneous interpretation. On-device processing needs no API key.')}</small>
        </span>
        <input
          type="password"
          value={draft}
          placeholder={hasOpenaiKey ? t('設定済み（変更する場合のみ入力）', 'Configured (enter only to replace)') : t('未設定', 'Not configured')}
          autoComplete="off"
          onChange={(event) => onDraftChange(event.target.value)}
        />
      </label>
      <div className="credential-actions">
        {hasOpenaiKey && (
          <button type="button" className="secondary" disabled={savingCredential} onClick={onClearCredential}>
            {t('APIキーを解除', 'Remove API key')}
          </button>
        )}
        <button
          type="button"
          className="primary"
          disabled={savingCredential || draft.trim().length === 0}
          onClick={onSaveCredential}
        >
          {savingCredential ? t('保存中…', 'Saving…') : t('APIキーを保存', 'Save API key')}
        </button>
      </div>
    </section>
  )
}

/** P-09: shared HeaderBar keeps a compile-time edition boundary. */
// Personalのprovider直課金説明はSettingsから到達できる。会議中の主ツールバーへ
// 恒常CTAとして重複させず、セッション操作と実行状態だけを残す。
export const EDITION_BOOST_COST_COPY = {
  ja: '利用量に応じてOpenAIから直接請求されます。',
  en: 'OpenAI bills you directly for usage.'
}
export const SHOW_SHARED_BILLING_BADGE = false
/** Personal (BYOK) has nothing to buy: no ticket chip. */
export const SHOW_TICKET_CHIP = false
export const SHOW_GENERIC_LLM_TIER_BADGE = true
export const SHOW_GENERIC_CLOUD_DIAGNOSTIC_BADGE = true
export const EDITION_CLOUD_UNAVAILABLE_TITLE =
  '同時通訳はクラウド接続が必要です。インターネット接続とAPIキー(⚙設定)をご確認ください'

export function EditionHeaderStatus(_: EditionHeaderStatusProps): null {
  return null
}

/** S37-A1: Personal has no account (BYOK), so the sidebar foot keeps only the plan label. */
export const HAS_ACCOUNT_ENTRY = false
export function EditionAccountEntry(_: EditionAccountEntryProps): null {
  return null
}

export function createEditionBillingGateway(): EditionBillingGateway {
  const personal = createPersonalBillingGateway()
  return {
    kind: 'personal',
    async loadSnapshot(locale) {
      const presentation = parsePersonalBillingPresentation(personalPresentation)
      return {
        presentation: 'personal_reference',
        money: await personal.loadSnapshot(),
        price: personalPriceSnapshot(presentation),
        catalogSnapshotId: `personal:${presentation.source_catalog_version}`,
        purchaseAction: createPersonalPurchaseAction(locale),
        legalDocuments: presentation.legal_documents
      }
    },
    beginPurchase: () => personal.beginPurchase(),
    reopenCheckout: async () => ({ kind: 'unsupported_in_personal' }),
    recheck: async () => null,
    openLegalDocument: async (kind, version) =>
      await window.cockpit?.personalBillingOpenLegal?.(kind, version) ?? false
  }
}

export { AccountBillingSurface } from '../billing/AccountBillingSurface'
