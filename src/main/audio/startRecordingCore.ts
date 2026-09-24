import type { AppStatus } from '@shared/types'
import type { RecordingStartInput } from './recordingStartInput'
import type { CaptureTapStartResult } from '../runtimeAudioGate'

/**
 * LF-14 production orchestration owner.
 *
 * ListenPipeline owns AudioJournal + STT; CaptureTapLifecycle owns the system
 * tap generation. This function is the single ordering boundary used by the
 * real IPC handler and by contract tests.
 */
export async function startRecordingCore(
  input: RecordingStartInput,
  deps: {
    readonly currentStatus: () => AppStatus
    readonly ensurePermission: () => Promise<boolean>
    readonly prepareMeeting: () => void
    readonly startListen: (input: RecordingStartInput) => Promise<AppStatus>
    readonly startTap: () => Promise<CaptureTapStartResult>
    /**
     * L2/CORE-2(監査 2026-09-24): 取込(tap)の起動後に待つもの(Boost の settle 等)。取込の前に待つと
     * その間の相手ch音声が journal に入らない
     */
    readonly afterCapture?: () => Promise<void>
    readonly announceTapFailure: () => void
    readonly rollback: () => Promise<AppStatus>
    /** MeetingRuntimeCoordinator の start/reset/stop ownership guard。 */
    readonly canCommit?: () => boolean
  }
): Promise<AppStatus> {
  const canCommit = deps.canCommit ?? (() => true)
  const current = deps.currentStatus()
  if (current.listening) return current
  if (!(await deps.ensurePermission())) return deps.currentStatus()
  if (!canCommit()) return deps.currentStatus()

  deps.prepareMeeting()
  const listening = await deps.startListen(input)
  if (!canCommit()) return deps.currentStatus()
  if (!listening.listening) return listening

  const tap = await deps.startTap()
  if (!canCommit()) return deps.currentStatus()
  if (tap.ok) {
    await deps.afterCapture?.()
    return deps.currentStatus()
  }

  deps.announceTapFailure()
  return deps.rollback()
}
