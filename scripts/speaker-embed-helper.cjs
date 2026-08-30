'use strict'

const readline = require('node:readline')

const nodePath = process.env.NODE_PATH?.trim() || '(unset)'

function write(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

let extractor
try {
  const model = process.argv[2]
  if (!model) throw new Error('speaker embedding model path is required')
  const { SpeakerEmbeddingExtractor } = require('sherpa-onnx-node')
  extractor = new SpeakerEmbeddingExtractor({ model, provider: 'cpu', debug: 0 })
  write({ ready: true, dim: extractor.dim })
} catch (error) {
  const message = error instanceof Error ? error.message : String(error)
  write({ ready: false, error: `${message}; sherpa-onnx-node NODE_PATH=${nodePath}` })
  process.exitCode = 1
  setImmediate(() => process.exit(1))
}

if (extractor) {
  const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
  input.on('line', (line) => {
    let id
    try {
      const request = JSON.parse(line)
      id = request.id
      if ((typeof id !== 'string' && typeof id !== 'number') || typeof request.pcm !== 'string') {
        throw new Error('request must contain id and base64 pcm')
      }
      const pcm = Buffer.from(request.pcm, 'base64')
      if (pcm.length === 0 || pcm.length % 2 !== 0) throw new Error('pcm must be non-empty PCM16')

      const samples = new Float32Array(pcm.length / 2)
      for (let i = 0; i < samples.length; i++) samples[i] = pcm.readInt16LE(i * 2) / 32768
      const stream = extractor.createStream()
      stream.acceptWaveform({ samples, sampleRate: 16_000 })
      stream.inputFinished()
      if (!extractor.isReady(stream)) throw new Error('not enough audio for speaker embedding')
      const embedding = extractor.compute(stream)
      write({ id, embedding: Array.from(embedding) })
    } catch (error) {
      write({ id: id ?? null, error: error instanceof Error ? error.message : String(error) })
    }
  })

  process.on('SIGTERM', () => {
    input.close()
    process.exit(0)
  })
}
