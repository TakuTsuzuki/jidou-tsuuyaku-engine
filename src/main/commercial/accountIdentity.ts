import type { CommercialAccountIdentity } from './types'

const MAX_NAME = 80
const MAX_EMAIL = 320

// Display-only text: strip controls/bidi overrides so a crafted profile name cannot reorder the UI.
const clean = (value: unknown, max: number): string | null => {
  if (typeof value !== 'string') return null
  // eslint-disable-next-line no-control-regex
  const text = value.replace(/[\u0000-\u001f\u007f‎‏‪-‮⁦-⁩]/gu, '').trim()
  return text.length > 0 && text.length <= max ? text : null
}

/**
 * S37-A1: who is signed in, for the account entry only. The payload is read (not verified) from the
 * access token main already holds; it grants nothing. The profile picture URL is deliberately
 * dropped: the renderer never receives URLs and never fetches third-party images (initials instead).
 */
export function accountIdentityFromAccessToken(token: string | undefined): CommercialAccountIdentity | null {
  if (!token) return null
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as {
      email?: unknown
      user_metadata?: { full_name?: unknown; name?: unknown } | null
    }
    const email = clean(payload.email, MAX_EMAIL)
    const metadata = payload.user_metadata && typeof payload.user_metadata === 'object' ? payload.user_metadata : {}
    const displayName = clean(metadata.full_name, MAX_NAME) ?? clean(metadata.name, MAX_NAME)
    if (!email?.includes('@') && !displayName) return null
    return { displayName, email: email?.includes('@') ? email : null }
  } catch {
    return null
  }
}
