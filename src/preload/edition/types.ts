export interface CommercialPreloadApi {
  commercialAuth(): Promise<unknown>
  commercialLogin(): Promise<unknown>
  commercialLogout(): Promise<unknown>
  commercialRefreshAccount(): Promise<unknown>
  commercialQuota(): Promise<unknown>
  commercialCatalog(): Promise<unknown>
  commercialConsents(): Promise<unknown>
  commercialAcceptConsents(requirements: unknown): Promise<unknown>
  commercialRedeemAdmission(campaignToken: string): Promise<unknown>
  commercialSupportCreate(input: { contact: string; severity: 'normal' | 'critical'; summary: string }): Promise<unknown>
  commercialSupportStatus(ticketId: string): Promise<unknown>
  commercialAccountExport(): Promise<unknown>
  commercialAccountDelete(confirmation: 'delete-account'): Promise<unknown>
  commercialAccountDeleteCancel(confirmation: 'recover-account'): Promise<unknown>
  commercialBillingPortal(): Promise<unknown>
  commercialBillingSource(source: 'monthly' | 'prepaid'): Promise<unknown>
  commercialBillingCatalog(): Promise<unknown>
  commercialBillingConfirm(sku: string): Promise<unknown>
  commercialBillingStatus(): Promise<unknown>
  commercialBillingRecheck(): Promise<unknown>
  commercialBillingReopen(): Promise<unknown>
  commercialBillingOpenLegal(kind: string, version: string): Promise<boolean>
}

export interface PersonalPreloadApi {
  personalBillingOpenLegal?(kind: string, version: string): Promise<boolean>
}
