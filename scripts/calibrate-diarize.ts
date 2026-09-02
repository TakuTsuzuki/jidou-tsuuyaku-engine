import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { config } from '../src/main/config'
import { cosineSimilarity } from '../src/main/pipeline/diarize/cluster'
import { EmbedClient } from '../src/main/pipeline/diarize/embedClient'

const execFileAsync = promisify(execFile)

interface Fixture {
  id: string
  speaker: string
  voiceBase: string
  locale: string
  text: string
}

const fixtures: Fixture[] = [
  {
    id: 'samantha-1',
    speaker: 'Samantha',
    voiceBase: 'Samantha',
    locale: 'en_US',
    text: 'The quarterly planning meeting starts with customer feedback and product priorities.'
  },
  {
    id: 'samantha-2',
    speaker: 'Samantha',
    voiceBase: 'Samantha',
    locale: 'en_US',
    text: 'Before we finish, let us review the schedule, the budget, and the next important milestone.'
  },
  {
    id: 'kyoko-1',
    speaker: 'Kyoko',
    voiceBase: 'Kyoko',
    locale: 'ja_JP',
    text: '本日の会議では、新しい製品の予定とお客様からのご意見について確認します。'
  },
  {
    id: 'eddy-1',
    speaker: 'Eddy',
    voiceBase: 'Eddy',
    locale: 'en_US',
    text: 'Our engineering team will prepare the demonstration and share the final results tomorrow.'
  }
]

async function main(): Promise<void> {
  const work = await mkdtemp(join(tmpdir(), 'jido-diarize-calibrate-'))
  const client = new EmbedClient({
    helper: config.diarize.helper,
    modelPath: config.diarize.modelPath,
    timeoutMs: config.diarize.embedTimeoutMs
  })
  try {
    const voices = await availableVoices()
    const embeddings = new Map<string, number[]>()
    const generated: Fixture[] = []
    for (const fixture of fixtures) {
      const voice = resolveVoice(voices, fixture.voiceBase, fixture.locale)
      if (!voice && fixture.voiceBase === 'Eddy') {
        console.warn('Eddy (en_US) voice is not installed; skipping the optional fixture')
        continue
      }
      if (!voice) throw new Error(`${fixture.voiceBase} (${fixture.locale}) voice is not installed`)
      const aiff = join(work, `${fixture.id}.aiff`)
      const wav = join(work, `${fixture.id}.wav`)
      await execFileAsync('/usr/bin/say', ['-v', voice, '-o', aiff, fixture.text])
      await execFileAsync('/usr/bin/afconvert', [aiff, wav, '-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1'])
      const embedding = await client.embed(readPcm16(await readFile(wav)))
      if (!embedding) throw new Error(`embedding failed: ${fixture.id}`)
      embeddings.set(fixture.id, embedding)
      generated.push(fixture)
    }

    const rows: Array<Record<string, string>> = []
    for (let i = 0; i < generated.length; i++) {
      for (let j = i + 1; j < generated.length; j++) {
        const a = generated[i]
        const b = generated[j]
        const similarity = cosineSimilarity(embeddings.get(a.id) ?? [], embeddings.get(b.id) ?? [])
        rows.push({
          pair: `${a.id} / ${b.id}`,
          relation: a.speaker === b.speaker ? 'same' : 'different',
          cosine: similarity.toFixed(3)
        })
      }
    }
    console.table(rows)
    console.log(`configured threshold: ${config.diarize.similarThreshold.toFixed(2)}`)
  } finally {
    await client.close()
    await rm(work, { recursive: true, force: true })
  }
}

async function availableVoices(): Promise<Array<{ name: string; locale: string }>> {
  const { stdout } = await execFileAsync('/usr/bin/say', ['-v', '?'], { maxBuffer: 2 * 1024 * 1024 })
  return stdout
    .split(/\r?\n/)
    .map((line) => line.match(/^(.+?)\s+([a-z]{2}_[A-Z]{2})\s+#/))
    .filter((match): match is RegExpMatchArray => match !== null)
    .map((match) => ({ name: match[1].trim(), locale: match[2] }))
}

function resolveVoice(
  voices: Array<{ name: string; locale: string }>,
  base: string,
  locale: string
): string | undefined {
  return voices.find(
    (voice) => voice.locale === locale && (voice.name === base || voice.name.startsWith(`${base} (`))
  )?.name
}

function readPcm16(wav: Buffer): Buffer {
  if (wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('afconvert did not produce a WAV file')
  }
  let format: { encoding: number; channels: number; sampleRate: number; bits: number } | undefined
  let data: Buffer | undefined
  for (let offset = 12; offset + 8 <= wav.length; ) {
    const id = wav.toString('ascii', offset, offset + 4)
    const size = wav.readUInt32LE(offset + 4)
    const body = offset + 8
    if (body + size > wav.length) break
    if (id === 'fmt ' && size >= 16) {
      format = {
        encoding: wav.readUInt16LE(body),
        channels: wav.readUInt16LE(body + 2),
        sampleRate: wav.readUInt32LE(body + 4),
        bits: wav.readUInt16LE(body + 14)
      }
    } else if (id === 'data') {
      data = Buffer.from(wav.subarray(body, body + size))
    }
    offset = body + size + (size % 2)
  }
  if (
    !format ||
    format.encoding !== 1 ||
    format.channels !== 1 ||
    format.sampleRate !== 16_000 ||
    format.bits !== 16
  ) {
    throw new Error('expected PCM16/16kHz/mono WAV')
  }
  if (!data || data.length === 0) throw new Error('say/afconvert produced an empty WAV in this environment')
  return data
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
