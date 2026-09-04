'use strict'

const readline = require('node:readline')
const { isMainThread, parentPort, Worker, workerData } = require('node:worker_threads')

const nodePath = process.env.NODE_PATH?.trim() || '(unset)'

/**
 * S59: sherpa's synchronous native compute must never occupy the process thread
 * that owns stdin EOF / SIGTERM. A killed Electron/test parent closes stdin; the
 * lightweight parent below can then exit the whole helper even while this worker
 * is blocked inside native code.
 */
if (!isMainThread) {
  runInferenceWorker()
} else {
  runProtocolParent()
}

function runInferenceWorker() {
  if (!parentPort) process.exit(1)

  let extractor
  try {
    const model = workerData?.model
    if (!model) throw new Error('speaker embedding model path is required')
    const { SpeakerEmbeddingExtractor } = require('sherpa-onnx-node')
    extractor = new SpeakerEmbeddingExtractor({ model, provider: 'cpu', debug: 0 })
    parentPort.postMessage({ ready: true, dim: extractor.dim })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    parentPort.postMessage({ ready: false, error: `${message}; sherpa-onnx-node NODE_PATH=${nodePath}` })
    setImmediate(() => process.exit(1))
    return
  }

  parentPort.on('message', (line) => {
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
      parentPort.postMessage({ id, embedding: Array.from(embedding) })
    } catch (error) {
      parentPort.postMessage({ id: id ?? null, error: error instanceof Error ? error.message : String(error) })
    }
  })
}

function runProtocolParent() {
  const model = process.argv[2]
  if (!model) {
    write({ ready: false, error: `speaker embedding model path is required; sherpa-onnx-node NODE_PATH=${nodePath}` })
    process.exit(1)
  }

  const worker = new Worker(__filename, { workerData: { model } })
  const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
  let shuttingDown = false
  let ready = false
  let inputClosed = false
  let startupEofTimer

  const shutdown = (code) => {
    if (shuttingDown) return
    shuttingDown = true
    input.close()
    void worker.terminate()
    process.exit(code)
  }

  worker.on('message', (message) => {
    if (message?.ready === true) ready = true
    write(message)
    if (inputClosed && message?.ready !== undefined) {
      if (startupEofTimer) clearTimeout(startupEofTimer)
      shutdown(message.ready === true ? 0 : 1)
    }
  })
  worker.once('error', (error) => {
    if (shuttingDown) return
    if (!ready) write({ ready: false, error: `${error.name}; sherpa-onnx-node NODE_PATH=${nodePath}` })
    shutdown(1)
  })
  worker.once('exit', (code) => {
    if (!shuttingDown) shutdown(code === 0 ? 1 : code)
  })
  input.on('line', (line) => worker.postMessage(line))
  input.once('close', () => {
    inputClosed = true
    if (ready) {
      shutdown(0)
      return
    }
    // Preserve the readiness probe contract for a caller that closes stdin
    // immediately, but never let a model constructor strand an orphan when
    // the parent disappears before ready.
    startupEofTimer = setTimeout(() => shutdown(0), 250)
  })
  process.once('SIGTERM', () => shutdown(0))
}

function write(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}
