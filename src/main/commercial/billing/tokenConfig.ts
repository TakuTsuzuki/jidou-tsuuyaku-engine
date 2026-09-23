export interface BillingAppConfig { version: 1; mode: 'test'; appId: string; apiUrl: string; authUrl: string; authKey: string }
/** Same trust boundary as billing/sdk/client.js, plus binding to the app's existing Auth. */
export function parseBillingAppToken(token: unknown, existingAuthUrl: string): BillingAppConfig | null {
  if (typeof token !== 'string' || !token.startsWith('billing_pk_test_') || token.length > 8192) return null
  try {
    const encoded = token.slice(16)
    if (!/^[A-Za-z0-9_-]+$/.test(encoded)) return null
    const c = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'))
    const auth = new URL(c.authUrl), api = new URL(c.apiUrl), existing = new URL(existingAuthUrl)
    if (c.version !== 1 || c.mode !== 'test' || typeof c.appId !== 'string' || !/^[a-z][a-z0-9-]{2,23}$/.test(c.appId) ||
      auth.protocol !== 'https:' || api.protocol !== 'https:' || api.origin !== auth.origin || !/^[a-z]{20}\.supabase\.co$/.test(auth.hostname) ||
      auth.port || api.port || auth.username || auth.password || api.username || api.password || api.search || api.hash ||
      auth.pathname !== '/' || auth.search || auth.hash ||
      api.pathname !== `/functions/v1/${c.appId === 'jido' ? 'billing' : `billing-${c.appId}`}` ||
      typeof c.authKey !== 'string' || c.authKey.length > 2048 ||
      existing.href !== auth.href) return null
    return { version: 1, mode: 'test', appId: c.appId, authUrl: auth.origin, apiUrl: api.href, authKey: c.authKey }
  } catch { return null }
}
export function stripeBillingUrl(value: unknown, intent: 'checkout' | 'portal'): string | null {
  if (typeof value !== 'string') return null
  const host = intent === 'checkout' ? 'checkout.stripe.com' : 'billing.stripe.com'
  try {
    const url = new URL(value)
    return value.startsWith(`https://${host}/`) && url.protocol === 'https:' && url.host === host &&
      !url.username && !url.password ? url.href : null
  } catch { return null }
}
