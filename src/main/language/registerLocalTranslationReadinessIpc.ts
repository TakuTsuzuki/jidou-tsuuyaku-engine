import { IPC } from '../../shared/ipc'
import {
  parseLocalTranslationPair,
  type LocalTranslationReadinessResult
} from '../../shared/localTranslationReadiness'
import type { LocalTranslationReadinessService } from './LocalTranslationReadinessService'

interface IpcMainLike {
  handle(
    channel: string,
    listener: (event: unknown, payload: unknown) => Promise<LocalTranslationReadinessResult>
  ): void
}

export function registerLocalTranslationReadinessIpc(
  ipcMain: IpcMainLike,
  service: LocalTranslationReadinessService
): void {
  ipcMain.handle(IPC.R2M.LANGUAGE_LOCAL_READINESS, async (_event, payload) => {
    const pair = parseLocalTranslationPair(payload)
    if (!pair) return { ok: false, reason: 'invalid_pair' }
    const readiness = await service.refreshForSettings(pair)
    return { ok: true, pair, readiness }
  })
  ipcMain.handle(IPC.R2M.LANGUAGE_LOCAL_PREPARE, async (_event, payload) => {
    const pair = parseLocalTranslationPair(payload)
    if (!pair) return { ok: false, reason: 'invalid_pair' }
    const readiness = await service.prepare(pair)
    return { ok: true, pair, readiness }
  })
}
