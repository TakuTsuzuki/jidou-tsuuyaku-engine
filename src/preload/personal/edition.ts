import { ipcRenderer } from 'electron'
import { IPC } from '@shared/ipc'

/** Personal exposes one typed local-artifact legal intent and no remote transport. */
export const editionApi = {
  personalBillingOpenLegal: (kind: string, version: string): Promise<boolean> =>
    ipcRenderer.invoke(IPC.R2M.PERSONAL_BILLING_LEGAL_OPEN, { kind, version })
}
