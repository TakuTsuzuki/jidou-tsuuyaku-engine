import type { EventEmitter } from 'node:events'
import type { Writable, Readable } from 'node:stream'
import {
  decodeNinjaMicHelperAckV1,
  NINJAMIC_ACK_BYTES_V1,
  NINJAMIC_DESCRIPTOR_BYTES_V1,
  type NinjaMicHelperAckV1
} from './NinjaMicHelperProtocolV1'

export interface NinjaMicDescriptorTransport {
  exchange(frame: Buffer, deadlineMs: number, signal?: AbortSignal): Promise<NinjaMicHelperAckV1>
  fence(reason: string): void
}

interface PendingAck {
  settled: boolean
  resolve(value: NinjaMicHelperAckV1): void
  reject(error: Error): void
  arm(): void
}

/** Narrow injected helper boundary; process creation remains owned by helperProcesses/PcmPlayer. */
export interface AudioRouteChild extends EventEmitter {
  stdin: Writable
  stdout: Readable
  kill(signal: NodeJS.Signals): boolean
}

/**
 * Production fixed-frame child transport. stdin accepts only complete 32,928-byte NMRD frames;
 * stdout accepts only complete 168-byte NMAK frames. All writes run on one lane.
 */
export class AudioRouteCoordinator implements NinjaMicDescriptorTransport {
  private readonly pendingAcks: PendingAck[] = []
  private carry = Buffer.alloc(0)
  private lane: Promise<void> = Promise.resolve()
  private fenced = false

  constructor(private readonly child: AudioRouteChild) {
    child.stdout.on('data', (chunk: Buffer) => this.consumeStdout(Buffer.from(chunk)))
    child.stdout.on('end', () => this.fence('helper-stdout-eof'))
    child.stdout.on('error', () => this.fence('helper-stdout-error'))
    child.stdin.on('error', () => this.fence('helper-stdin-error'))
    child.on('exit', () => this.fence('helper-exit'))
  }

  exchange(frame: Buffer, deadlineMs: number, signal?: AbortSignal): Promise<NinjaMicHelperAckV1> {
    if (this.fenced) return Promise.reject(new Error('route-fenced'))
    if (frame.byteLength !== NINJAMIC_DESCRIPTOR_BYTES_V1) return Promise.reject(new Error('descriptor-size-invalid'))
    let resolveResult!: (value: NinjaMicHelperAckV1) => void
    let rejectResult!: (error: Error) => void
    const result = new Promise<NinjaMicHelperAckV1>((resolve, reject) => {
      resolveResult = resolve; rejectResult = reject
    })
    let timer: ReturnType<typeof setTimeout> | undefined
    let abort: (() => void) | undefined
    const cleanup = (): void => {
      if (timer) clearTimeout(timer)
      if (abort) signal?.removeEventListener('abort', abort)
    }
    const pending: PendingAck = {
      settled: false,
      resolve: (ack) => {
        if (pending.settled) return
        pending.settled = true; cleanup(); resolveResult(ack)
      },
      reject: (error) => {
        if (pending.settled) return
        pending.settled = true; cleanup(); rejectResult(error)
      },
      arm: () => {
        if (pending.settled) return
        abort = () => this.rejectAndFence(pending, new Error('descriptor-ack-aborted'))
        if (signal?.aborted) return abort()
        signal?.addEventListener('abort', abort, { once: true })
        timer = setTimeout(() => this.rejectAndFence(pending, new Error('descriptor-ack-deadline')), deadlineMs)
        timer.unref?.()
      }
    }
    const run = async (): Promise<void> => {
      if (this.fenced || signal?.aborted) {
        pending.reject(new Error('route-fenced'))
        return
      }
      this.pendingAcks.push(pending)
      try {
        await this.writeFully(Buffer.from(frame), deadlineMs, signal)
        pending.arm()
      } catch (error) {
        const reason = error instanceof Error ? error : new Error('route-transport-failed')
        const index = this.pendingAcks.indexOf(pending)
        if (index >= 0) this.pendingAcks.splice(index, 1)
        pending.reject(reason)
        this.fence(reason.message)
      }
    }
    // Only full-frame writes serialize. ACK waiting is independent, allowing the exact five
    // admitted DATA descriptors to remain outstanding without interleaving pipe bytes.
    this.lane = this.lane.then(run, run)
    return result
  }

  fence(reason: string): void {
    if (this.fenced) return
    this.fenced = true
    const error = new Error(reason)
    while (this.pendingAcks.length > 0) this.pendingAcks.shift()!.reject(error)
    this.carry = Buffer.alloc(0)
    this.child.stdin.destroy(error)
    this.child.kill('SIGTERM')
  }

  private consumeStdout(chunk: Buffer): void {
    if (this.fenced) return
    this.carry = Buffer.concat([this.carry, chunk])
    while (this.carry.length >= NINJAMIC_ACK_BYTES_V1) {
      const pending = this.pendingAcks.shift()
      if (!pending) {
        this.fence('unsolicited-helper-ack')
        return
      }
      const frame = this.carry.subarray(0, NINJAMIC_ACK_BYTES_V1)
      this.carry = this.carry.subarray(NINJAMIC_ACK_BYTES_V1)
      try { pending.resolve(decodeNinjaMicHelperAckV1(frame)) } catch (error) {
        pending.reject(error instanceof Error ? error : new Error('helper-ack-invalid'))
        this.fence('helper-ack-invalid')
        return
      }
    }
  }

  private rejectAndFence(pending: PendingAck, error: Error): void {
    const index = this.pendingAcks.indexOf(pending)
    if (index >= 0) this.pendingAcks.splice(index, 1)
    pending.reject(error)
    this.fence(error.message)
  }

  private async writeFully(frame: Buffer, deadlineMs: number, signal?: AbortSignal): Promise<void> {
    if (!Number.isSafeInteger(deadlineMs) || deadlineMs < 1) throw new Error('deadline-invalid')
    let timer: ReturnType<typeof setTimeout> | undefined
    let rejectDeadline: (error: Error) => void = () => undefined
    const timeout = new Promise<never>((_resolve, reject) => {
      rejectDeadline = reject
      timer = setTimeout(() => reject(new Error('descriptor-write-deadline')), deadlineMs)
      timer.unref?.()
    })
    const abort = (): void => rejectDeadline(new Error('descriptor-write-aborted'))
    signal?.addEventListener('abort', abort, { once: true })
    try {
      await Promise.race([new Promise<void>((resolve, reject) => {
        if (signal?.aborted || this.fenced || !this.child.stdin.writable) return reject(new Error('route-fenced'))
        const accepted = this.child.stdin.write(frame)
        if (accepted) resolve()
        else this.child.stdin.once('drain', resolve).once('error', reject)
      }), timeout])
    } finally {
      if (timer) clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
    }
  }

}
