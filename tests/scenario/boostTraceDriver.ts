/**
 * R15(差分検査)の共通ドライバ。同じ操作列を「旧 BillingRuntime(master)」と「新 reconciler」に流し、
 * 各手の後の (state.kind, boostBusy, providerMode) を記録する。両側とも同じ fake port 意味論で動く。
 */
import { processingPresentation, type MeetingProcessingState } from '@shared/processingState'

export type TraceStep = 'cloud' | 'local' | 'start' | 'stop' | 'probeFail' | 'probeOk' | 'refresh' | 'restartFailNext'
export const TRACE_STEPS: TraceStep[] = ['cloud', 'cloud', 'local', 'start', 'stop', 'probeFail', 'probeOk', 'refresh', 'restartFailNext']

export interface TraceObservation { readonly kind: MeetingProcessingState['kind']; readonly busy: boolean; readonly mode: 'local' | 'cloud'; readonly error: string | null }
export interface TraceRun { readonly seed: number; readonly steps: TraceStep[]; readonly observations: TraceObservation[] }

export interface TraceHarness {
  snapshot(): MeetingProcessingState
  providerMode(): 'local' | 'cloud'
  listening(): boolean
  setCloud(): Promise<void>
  setLocal(): Promise<void>
  startMeeting(): Promise<void>
  stopMeeting(): Promise<void>
  probe(ok: boolean): Promise<void>
  refresh(): Promise<void>
  failNextRestart(): void
  settle(): Promise<void>
}

export function rng(seed: number): () => number {
  let s = seed >>> 0
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 0x1_0000_0000 }
}

export async function runTrace(seed: number, length: number, harness: TraceHarness): Promise<TraceRun> {
  const random = rng(seed)
  const steps: TraceStep[] = []
  const observations: TraceObservation[] = []
  for (let i = 0; i < length; i += 1) {
    const step = TRACE_STEPS[Math.floor(random() * TRACE_STEPS.length)]!
    steps.push(step)
    let error: string | null = null
    try {
      switch (step) {
        case 'cloud': await harness.setCloud(); break
        case 'local': await harness.setLocal(); break
        case 'start': if (!harness.listening()) await harness.startMeeting(); break
        case 'stop': if (harness.listening()) await harness.stopMeeting(); break
        case 'probeFail': await harness.probe(false); break
        case 'probeOk': await harness.probe(true); break
        case 'refresh': await harness.refresh(); break
        case 'restartFailNext': harness.failNextRestart(); break
      }
    } catch (caught) {
      error = caught instanceof Error ? caught.message : String(caught)
    }
    await harness.settle()
    const state = harness.snapshot()
    observations.push({ kind: state.kind, busy: processingPresentation(state).boostBusy, mode: harness.providerMode(), error })
  }
  return { seed, steps, observations }
}
