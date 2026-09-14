import { readdir } from 'node:fs/promises'
import { join } from 'node:path'

/** Future recognizers are not part of either current edition, even through a transitive import. */
export function currentSpeechBoundary() {
  return {
    name: 'current-speech-boundary',
    moduleParsed(info) {
      if (info.id.replaceAll('\\', '/').includes('/experimental/')) {
        throw new Error(`Current product cannot import experimental code: ${info.id}`)
      }
    }
  }
}

/** Validate the assembled resources, including accidental future additions to extraResources. */
export async function assertCurrentSpeechResources(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (/whisper|^ggml.*\.(?:bin|gguf)$/iu.test(entry.name)) {
      throw new Error(`Whisper resource is forbidden in the current app: ${entry.name}`)
    }
    if (entry.isDirectory()) await assertCurrentSpeechResources(join(directory, entry.name))
  }
}
