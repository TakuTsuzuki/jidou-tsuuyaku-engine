/** P-09 Commercial entry. T98/T99 code must remain under src/main/commercial/. */
export const EDITION = 'commercial' as const
export const BUNDLE_MARKER = 'jido-commercial-edition'

import { ipcMain } from 'electron'
import { IPC } from '@shared/ipc'
import { CommercialController } from './auth'
import type { EditionRuntime } from '../editionBridge'
import { CommercialRelayCoordinator } from './relay/coordinator'

/** T98: the only edition-neutral bootstrap bridge into Commercial main code. */
export function createCommercialEdition(): EditionRuntime {
  const controller = new CommercialController()
  const relay = new CommercialRelayCoordinator(controller)
  return {
    relay,
    install(): void {
      controller.install()
      ipcMain.handle(IPC.R2M.COMMERCIAL_AUTH_GET, () => ({ ok: true as const, value: controller.authState() }))
      ipcMain.handle(IPC.R2M.COMMERCIAL_LOGIN, () => controller.beginLogin())
      ipcMain.handle(IPC.R2M.COMMERCIAL_LOGOUT, () => controller.logout())
      ipcMain.handle(IPC.R2M.COMMERCIAL_ACCOUNT_REFRESH, () => controller.refreshAccount())
      ipcMain.handle(IPC.R2M.COMMERCIAL_QUOTA_GET, () => controller.quota())
      ipcMain.handle(IPC.R2M.COMMERCIAL_CATALOG_GET, () => controller.catalog())
      ipcMain.handle(IPC.R2M.COMMERCIAL_CONSENTS_GET, () => controller.consents())
      ipcMain.handle(IPC.R2M.COMMERCIAL_CONSENTS_ACCEPT, (_event, requirements) =>
        controller.acceptConsents(Array.isArray(requirements) ? requirements : [])
      )
      ipcMain.handle(IPC.R2M.COMMERCIAL_PACK_PURCHASE, () => controller.createPackCheckout())
    },
    handleDeepLink(url: string): Promise<void> {
      return controller.handleDeepLink(url).then(() => undefined)
    }
  }
}
