#!/usr/bin/env node
import {
  ArtifactFactoryError,
  executeStage,
  loadArtifactContext,
  parseFactoryInvocation,
  writeBlockedResult,
  writeSuccessResult
} from './artifact-factory-lib.mjs'

let invocation
let context
try {
  invocation = parseFactoryInvocation(process.argv.slice(2))
  context = loadArtifactContext(invocation)
  const metrics = executeStage(invocation, context)
  if (metrics.blocked) {
    writeBlockedResult(context, invocation.stage, metrics.blocked)
    process.exitCode = 2
  } else {
    writeSuccessResult(context, metrics)
  }
} catch (error) {
  const message = error instanceof Error ? error.message : 'artifact factory failed'
  process.stderr.write(`artifact factory rejected: ${message}\n`)
  if (context && invocation && process.env.NINJAMIC_RESULT_PATH) {
    try { writeBlockedResult(context, invocation.stage, message) } catch { /* preserve first failure */ }
  }
  process.exitCode = error instanceof ArtifactFactoryError ? error.exitCode : 1
}
