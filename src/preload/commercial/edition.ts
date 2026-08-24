import { ipcRenderer } from 'electron'
import { IPC } from '@shared/ipc'
import type { CommercialPreloadApi } from '../edition/types'

/** Commercial-only preload surface. Tokens, checkout URLs, and idempotency keys remain in main. */
export const editionApi: CommercialPreloadApi = {
  commercialAuth: () => ipcRenderer.invoke(IPC.R2M.COMMERCIAL_AUTH_GET),
  commercialLogin: () => ipcRenderer.invoke(IPC.R2M.COMMERCIAL_LOGIN),
  commercialLogout: () => ipcRenderer.invoke(IPC.R2M.COMMERCIAL_LOGOUT),
  commercialRefreshAccount: () => ipcRenderer.invoke(IPC.R2M.COMMERCIAL_ACCOUNT_REFRESH),
  commercialQuota: () => ipcRenderer.invoke(IPC.R2M.COMMERCIAL_QUOTA_GET),
  commercialCatalog: () => ipcRenderer.invoke(IPC.R2M.COMMERCIAL_CATALOG_GET),
  commercialConsents: () => ipcRenderer.invoke(IPC.R2M.COMMERCIAL_CONSENTS_GET),
  commercialAcceptConsents: (requirements) =>
    ipcRenderer.invoke(IPC.R2M.COMMERCIAL_CONSENTS_ACCEPT, requirements),
  commercialBillingCatalog: () => ipcRenderer.invoke(IPC.R2M.COMMERCIAL_BILLING_CATALOG),
  commercialBillingConfirm: (catalogSnapshotId) =>
    ipcRenderer.invoke(IPC.R2M.COMMERCIAL_BILLING_CONFIRM, catalogSnapshotId),
  commercialBillingStatus: () => ipcRenderer.invoke(IPC.R2M.COMMERCIAL_BILLING_STATUS),
  commercialBillingRecheck: () => ipcRenderer.invoke(IPC.R2M.COMMERCIAL_BILLING_RECHECK),
  commercialBillingReopen: () => ipcRenderer.invoke(IPC.R2M.COMMERCIAL_BILLING_REOPEN),
  commercialBillingOpenLegal: (kind, version) =>
    ipcRenderer.invoke(IPC.R2M.COMMERCIAL_BILLING_LEGAL_OPEN, { kind, version })
}
