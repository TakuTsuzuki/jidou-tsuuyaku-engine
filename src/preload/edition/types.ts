export interface CommercialPreloadApi {
  commercialAuth(): Promise<unknown>
  commercialLogin(): Promise<unknown>
  commercialLogout(): Promise<unknown>
  commercialRefreshAccount(): Promise<unknown>
  commercialQuota(): Promise<unknown>
  commercialCatalog(): Promise<unknown>
  commercialConsents(): Promise<unknown>
  commercialAcceptConsents(requirements: unknown): Promise<unknown>
  commercialBillingCatalog(): Promise<unknown>
  commercialBillingConfirm(catalogSnapshotId: string): Promise<unknown>
  commercialBillingStatus(): Promise<unknown>
  commercialBillingRecheck(): Promise<unknown>
  commercialBillingReopen(): Promise<unknown>
  commercialBillingOpenLegal(kind: string, version: string): Promise<boolean>
}

export interface PersonalPreloadApi {
  personalBillingOpenLegal?(kind: string, version: string): Promise<boolean>
}
