import { vi } from 'vitest'
import type { RouteBoundary, RouteResult, View } from '../../src/main/audioRoute'

/**
 * 既定入力経路のフェイク。**CoreAudio も journal も触らない。**
 *
 * 経路そのものの事故(観測・journal・期限・外部奪取)は ghost OS 試験台
 * `tests/audioRouteGhost.test.ts` が所有する。ここが検査するのは
 * 「Speak が経路の結果をどう扱うか」だけなので、ON/OFF は mock 関数で差し替える。
 */
export const routeOn = vi.fn<() => Promise<{ ok: boolean; reason?: string; realMicName: string | null }>>()
export const routeOff = vi.fn<() => Promise<void>>()

export function resetRouteMock(): void {
  routeOn.mockReset().mockResolvedValue({ ok: true, realMicName: 'Built-in Mic' })
  routeOff.mockReset().mockResolvedValue(undefined)
}
resetRouteMock()

/** 最後に作ったフェイク経路へ、Speak の外で起きた経路の変化(外部奪取の fault 等)を流す */
export let publishRouteView: (view: View) => void = () => undefined

export function fakeRoute(): RouteBoundary {
  const listeners = new Set<(view: View) => void>()
  let view: View = { kind: 'idle', inputUID: 'built-in' }
  const results = new Map<string, Promise<RouteResult>>()
  /**
   * 実 Route(`src/main/audioRoute/index.ts`)と同じく、新しい要求が来たら古い要求の待機は
   * その場で `superseded` で終わる(古い要求の結果が後から届いても、待機者へは返らない)。
   */
  let latest: string | null = null
  const supersede = new Map<string, () => void>()
  const publish = (next: View): void => {
    view = next
    for (const listener of listeners) listener(next)
  }
  publishRouteView = publish
  return {
    request(input) {
      const requestId = input.requestId
      if (latest !== null && latest !== requestId) supersede.get(latest)?.()
      latest = requestId
      let onSuperseded!: () => void
      const superseded = new Promise<RouteResult>((resolve) => {
        onSuperseded = () => resolve({ kind: 'superseded', requestId })
      })
      supersede.set(requestId, onSuperseded)
      const settle = (result: Promise<RouteResult>): void => {
        results.set(requestId, Promise.race([result, superseded]))
      }
      if (input.kind === 'on') {
        settle(routeOn().then(
          (r): RouteResult => {
            if (!r.ok) {
              publish({ kind: 'fault', reason: r.reason ?? 'route unavailable' })
              return { kind: 'failed', requestId, reason: r.reason ?? 'route unavailable' }
            }
            publish({
              kind: 'active', requestId, sessionId: input.sessionId,
              captureUID: 'built-in', captureName: r.realMicName ?? 'Built-in Mic'
            })
            return { kind: 'ready', requestId, captureUID: 'built-in', captureName: r.realMicName ?? 'Built-in Mic' }
          },
          (error: unknown): RouteResult => {
            const reason = (error as Error).message
            publish({ kind: 'fault', reason })
            return { kind: 'failed', requestId, reason }
          }
        ))
        return
      }
      settle(routeOff().then(
        (): RouteResult => {
          publish({ kind: 'idle', inputUID: 'built-in' })
          return { kind: 'restored', requestId, inputUID: 'built-in' }
        },
        (error: unknown): RouteResult => {
          const reason = (error as Error).message
          publish({ kind: 'fault', reason })
          return { kind: 'failed', requestId, reason }
        }
      ))
    },
    settled: (requestId) => requestId !== latest
      ? Promise.resolve<RouteResult>({ kind: 'superseded', requestId })
      : results.get(requestId) ?? Promise.resolve<RouteResult>({ kind: 'superseded', requestId }),
    snapshot: () => view,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    dispose: () => listeners.clear()
  }
}
