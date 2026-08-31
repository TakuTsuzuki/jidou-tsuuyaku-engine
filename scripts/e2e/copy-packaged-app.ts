import { cpSync } from 'node:fs'

export function copyPackagedAppVerbatim(source: string, destination: string): void {
  cpSync(source, destination, {
    recursive: true,
    dereference: false,
    preserveTimestamps: true,
    verbatimSymlinks: true,
    errorOnExist: true,
    force: false
  })
}
