import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const electronMock = vi.hoisted(() => ({ handlers: new Map<string, Function>() }))
vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, handler: Function) => electronMock.handlers.set(channel, handler) }
}))

import {
  allowedExternalHttpsUrl,
  authorizeRendererWebContents,
  externalHttpsHosts,
  isTrustedIpcInvoke,
  revokeRendererWebContents,
  trustedIpcMain
} from '../src/main/ipcTrust'
import { readCompositionRoot } from './helpers/compositionRoot'

function trustedEvent(contents: object, url = 'file:///Applications/Jido.app/Contents/Resources/app.asar/out/renderer/index.html') {
  const mainFrame = { url }
  return { sender: Object.assign(contents, { mainFrame }), senderFrame: mainFrame }
}

describe('commercial privileged Electron trust boundary', () => {
  beforeEach(() => electronMock.handlers.clear())

  it('admits only the authorized exact main frame and rejects subframe/origin/path mutations', async () => {
    const contents = {}
    const entry = 'file:///Applications/Jido.app/Contents/Resources/app.asar/out/renderer/index.html'
    authorizeRendererWebContents(contents as never, entry)
    const event = trustedEvent(contents, entry)
    expect(isTrustedIpcInvoke(event as never)).toBe(true)
    expect(isTrustedIpcInvoke({ ...event, senderFrame: { url: entry } } as never)).toBe(false)
    expect(isTrustedIpcInvoke(trustedEvent({}, entry) as never)).toBe(false)
    expect(isTrustedIpcInvoke(trustedEvent(contents, entry.replace('index.html', 'evil.html')) as never)).toBe(false)
    ;(contents as { mainFrame?: unknown }).mainFrame = event.senderFrame

    const effect = vi.fn((_event: unknown, _payload: unknown) => 'ok')
    trustedIpcMain.handle('commercial:money-effect', effect)
    const handler = electronMock.handlers.get('commercial:money-effect')!
    expect(() => handler(trustedEvent({}, entry), { amount: 1000 })).toThrow('ipc_sender_forbidden')
    expect(effect).not.toHaveBeenCalled()
    expect(await handler(event, { amount: 1000 })).toBe('ok')
    revokeRendererWebContents(contents as never)
  })

  it('opens only exact owner-configured HTTPS hosts with no credential or port ambiguity', () => {
    const hosts = externalHttpsHosts('checkout.stripe.com, legal.example.jp')
    expect(allowedExternalHttpsUrl('https://checkout.stripe.com/pay/x', hosts))
      .toBe('https://checkout.stripe.com/pay/x')
    for (const invalid of [
      'http://checkout.stripe.com/pay/x', 'https://evil.checkout.stripe.com/pay/x',
      'https://checkout.stripe.com:444/pay/x', 'https://user:pass@checkout.stripe.com/pay/x',
      'javascript:alert(1)'
    ]) expect(allowedExternalHttpsUrl(invalid, hosts)).toBeNull()
  })

  it('production BrowserWindow, navigation and CSP stay fail-closed', () => {
    const main = readCompositionRoot()
    const html = readFileSync(resolve('src/renderer/index.html'), 'utf8')
    expect(main).toMatch(/sandbox:\s*true/u)
    expect(main).toMatch(/contextIsolation:\s*true/u)
    expect(main).toMatch(/nodeIntegration:\s*false/u)
    expect(main).toContain("webContents.on('will-navigate', (event) => event.preventDefault())")
    expect(main).toContain("webContents.on('will-redirect', (event) => event.preventDefault())")
    expect(main).toContain('allowedExternalHttpsUrl(url, externalHosts)')
    for (const directive of [
      "default-src 'self'", "base-uri 'none'", "object-src 'none'", "frame-src 'none'",
      "form-action 'none'", "connect-src 'none'", "script-src 'self'"
    ]) expect(html).toContain(directive)
  })

  it('preload exposes no arbitrary channel, raw send or secret getter', () => {
    const preload = readFileSync(resolve('src/preload/index.ts'), 'utf8')
    expect(preload).not.toMatch(/ipcRenderer\.send\(/u)
    expect(preload).not.toMatch(/getOpenAiApiKey|accessToken|refreshToken/u)
    expect(preload).toContain('if (!valid.includes(channel)) throw new Error')
    const commercial = readFileSync(resolve('src/main/commercial/edition.ts'), 'utf8')
    expect(commercial).toContain("trustedIpcMain as ipcMain")
    expect(commercial).toContain('new TokenBilling(')
    expect(commercial).toContain("new Set(['checkout.stripe.com', 'billing.stripe.com'])")
    expect(commercial).not.toContain('createPackPurchase')
  })

  it('one pinned Node/npm toolchain owns install, test and packaging', () => {
    const pkg = JSON.parse(readFileSync(resolve('package.json'), 'utf8'))
    const lock = JSON.parse(readFileSync(resolve('package-lock.json'), 'utf8'))
    expect(readFileSync(resolve('.nvmrc'), 'utf8').trim()).toBe('20.19.3')
    expect(pkg.packageManager).toBe('npm@10.7.0')
    expect(pkg.engines).toEqual({ node: '20.19.3', npm: '10.7.0' })
    expect(lock.packages[''].engines).toEqual(pkg.engines)
    expect(pkg.devDependencies['electron-builder']).toBe('26.0.20')
    expect(lock.packages['node_modules/electron-builder'].version).toBe('26.0.20')
    expect(lock.packages['node_modules/@electron/rebuild']).toMatchObject({
      version: '3.7.2',
      engines: { node: '>=12.13.0' }
    })
  })
})
