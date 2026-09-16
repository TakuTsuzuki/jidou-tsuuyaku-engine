import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Phase 9: the composition root is `src/main/index.ts` plus the runtime modules it
 * sequences. Source-string guards that used to pin `index.ts` read the concatenation
 * (index first) so a move-only extraction cannot silently drop a guarded line.
 */
export const COMPOSITION_ROOT_FILES = [
  'src/main/index.ts',
  'src/main/runtime/compositionState.ts',
  'src/main/runtime/UiIpcRegistry.ts',
  'src/main/runtime/BillingRuntime.ts',
  'src/main/runtime/BoostRuntime.ts',
  'src/main/runtime/AudioRuntime.ts'
] as const

export function compositionRootFile(relative: string): string {
  return join(process.cwd(), relative)
}

export function readCompositionRootFile(relative: string): string {
  return readFileSync(compositionRootFile(relative), 'utf8')
}

/** index.ts followed by every runtime module that exists, joined with a newline. */
export function readCompositionRoot(): string {
  return COMPOSITION_ROOT_FILES
    .map(compositionRootFile)
    .filter((path) => existsSync(path))
    .map((path) => readFileSync(path, 'utf8'))
    .join('\n')
}
