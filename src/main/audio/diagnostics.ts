import { config } from '../config'
import {
  audioDeviceStatus,
  createMicFeed,
  createPcmPlayer
} from '../helperProcesses'
import { runVirtualMicSelfTest } from '../audioSelfTest'
import type { LoopbackResult } from '@shared/types'

/**
 * S6-7: 製品用の音声診断composition root。
 *
 * IPC、課金、設定UIからCoreAudio helperの組み合わせを隠し、
 * 実ドライバで検証した準備同期・閛e値・観測窓を1か所に固定する。
 */
export function runConfiguredVirtualMicSelfTest(): Promise<LoopbackResult> {
  return runVirtualMicSelfTest({
    deviceStatus: audioDeviceStatus,
    virtualMicCandidates: config.virtualMic.candidates,
    createPlayer: (handlers) =>
      createPcmPlayer('self-test', { inputRate: 24_000, prerollMs: 0, ...handlers }),
    createFeed: (handlers) =>
      createMicFeed('self-test', { outputRate: 16_000, chunkFrames: 800, ...handlers }),
    ...config.virtualMic.selfTest
  })
}
