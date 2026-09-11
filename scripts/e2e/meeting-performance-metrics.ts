export interface UiTiming {
  id: string
  receivedAt: number
  paintOpportunityAt: number | null
}

/** Only an actually rendered successor can account for a coalesced update. */
export function unrenderedUpdates<T extends UiTiming>(events: readonly T[]): T[] {
  return events.filter((event, index) => event.paintOpportunityAt === null &&
    !events.slice(index + 1).some(next => next.id === event.id &&
      next.receivedAt - event.receivedAt <= 32 && next.paintOpportunityAt !== null &&
      next.paintOpportunityAt - event.receivedAt <= 100))
}

interface ProcessUsage {
  pid: number
  born: number
  ownSeconds: number
  exitedChildSeconds: number
  rssBytes: number
}
interface UsageSample {
  stage: string
  wallMs: number
  processes: ProcessUsage[]
  osServices: ProcessUsage[]
  osServicesUnreadable: number
}

/** Shared OS services: compare only adjacent observations of the same lifetime. */
export function observedServiceCpuDelta(before: ProcessUsage[], after: ProcessUsage[]): number {
  const previous = new Map(before.map(process => [`${process.pid}:${process.born}`, process]))
  return after.reduce((sum, process) => {
    const prior = previous.get(`${process.pid}:${process.born}`)
    return sum + (prior ? Math.max(0, process.ownSeconds - prior.ownSeconds) : 0)
  }, 0)
}

export function summarizeUsage(samples: UsageSample[]) {
  const familyCpu = (sample: UsageSample) => sample.processes.reduce((sum, process) =>
    sum + process.ownSeconds + process.exitedChildSeconds, 0)
  return [...new Set(samples.map(sample => sample.stage))].map(stage => {
    let seconds = 0, familySeconds = 0, serviceSeconds = 0
    for (let index = 1; index < samples.length; index++) {
      const before = samples[index - 1], after = samples[index]
      if (before.stage !== stage || after.stage !== stage) continue
      seconds += (after.wallMs - before.wallMs) / 1000
      familySeconds += Math.max(0, familyCpu(after) - familyCpu(before))
      serviceSeconds += observedServiceCpuDelta(before.osServices, after.osServices)
    }
    const observed = samples.filter(sample => sample.stage === stage)
    return {stage, seconds, familyCpuPercent: seconds ? familySeconds / seconds * 100 : null,
      sharedServiceCpuPercentLowerBound: seconds ? serviceSeconds / seconds * 100 : null,
      maxUnreadableServices: Math.max(0, ...observed.map(sample => sample.osServicesUnreadable)),
      peakFamilyRssBytes: Math.max(0, ...observed.map(sample => sample.processes.reduce((sum, p) => sum + p.rssBytes, 0)))}
  })
}
