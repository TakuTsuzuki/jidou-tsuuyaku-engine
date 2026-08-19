/** B-2: owner can rename the deep-link scheme by changing this one constant. */
export const COMMERCIAL_AUTH_SCHEME = 'jidotsuyaku'
export const COMMERCIAL_AUTH_CALLBACK_PATH = 'auth/callback'
/** owner裁定(DEC-04補遺)=Google。ログイン方式を替えるときの変更点はこの定数1つ。 */
export const COMMERCIAL_AUTH_PROVIDER = 'google'

export const COMMERCIAL_CHECKOUT_ALLOWED_HOSTS = (
  process.env.JIDO_COMMERCIAL_CHECKOUT_ALLOWED_HOSTS ?? 'checkout.stripe.com'
)
  .split(',')
  .map((host) => host.trim().toLowerCase())
  .filter(Boolean)

export interface CommercialRuntimeConfig {
  apiUrl: string
  supabaseUrl: string
  supabaseAnonKey: string
}

/** Values are intentionally environment-only; no deployment URL or key is bundled. */
export function commercialRuntimeConfig(): CommercialRuntimeConfig | null {
  const apiUrl = process.env.JIDO_COMMERCIAL_API_URL?.trim()
  const supabaseUrl = process.env.JIDO_COMMERCIAL_SUPABASE_URL?.trim()
  const supabaseAnonKey = process.env.JIDO_COMMERCIAL_SUPABASE_ANON_KEY?.trim()
  if (!apiUrl || !supabaseUrl || !supabaseAnonKey) return null

  try {
    if (new URL(apiUrl).protocol !== 'https:' || new URL(supabaseUrl).protocol !== 'https:') return null
  } catch {
    return null
  }
  return { apiUrl: apiUrl.replace(/\/$/, ''), supabaseUrl: supabaseUrl.replace(/\/$/, ''), supabaseAnonKey }
}

export function commercialCallbackUrl(): string {
  return `${COMMERCIAL_AUTH_SCHEME}://${COMMERCIAL_AUTH_CALLBACK_PATH}`
}
