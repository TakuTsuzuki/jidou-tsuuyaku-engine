import { execFile } from 'node:child_process'
import { readFile, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { Lang } from '@shared/types'
import type { TtsOptions, TtsProvider } from './TtsProvider'

const run = promisify(execFile)

/** macOS標準ボイス(言語別)。APIキー不要のローカルフォールバック */
export const VOICE: Record<Lang, string> = {
  en: 'Samantha',
  ja: 'Kyoko',
  zh: 'Tingting'
}

/** macOS `say` によるローカルTTS(キー不要・オフライン動作) */
export class SayTts implements TtsProvider {
  readonly name = 'say'
  private cancelled = false

  async synthesize(text: string, opts?: TtsOptions): Promise<Buffer> {
    this.cancelled = false
    const base = join(tmpdir(), `doji-tts-${Date.now()}`)
    const aiff = `${base}.aiff`
    const wav = `${base}.wav`
    try {
      await run('say', ['-v', opts?.voiceId || VOICE[opts?.lang ?? 'en'], '-o', aiff, text])
      if (this.cancelled) return Buffer.alloc(0)
      await run('afconvert', ['-f', 'WAVE', '-d', 'LEI16@24000', '-c', '1', aiff, wav])
      return await readFile(wav)
    } finally {
      void unlink(aiff).catch(() => {})
      void unlink(wav).catch(() => {})
    }
  }

  cancel(): void {
    this.cancelled = true
  }
}
