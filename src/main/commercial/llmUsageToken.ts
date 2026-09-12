/**
 * S67-3: the Commercial LLM entry (`/llm/v1/*`) is authorized by a short-lived platform usage
 * token, never by the user's own JWT. kakigori V2 keeps the LLM scope a credential unit that is
 * separate from the relay session, and `openapi-llm.yaml` accepts `kk_*` / `cgt_*` bearers only.
 *
 * SEAM (server-side recommendation 2026-09-12, contract change pending owner confirmation, not yet
 * implemented): `POST /api/llm/usage-tokens` on the Commercial `/api/*` surface, Supabase JWT bearer,
 * `Idempotency-Key` required (same key+payload → same token for 24h), body `{usage_scope:["llm.tokens"]}`,
 * 200 → `LlmUsageToken {token, token_type:"Bearer", usage_scope, expires_at}` (a `cut_`-class customer
 * session credential; no activation proof). TTL comes from `expires_at`, never a constant. Errors: 401
 * (JWT invalid / logged out), 403 consent_required|not_entitled|frozen, 409 idempotency_conflict, 429,
 * 503; 404 while unimplemented. 402 never happens here (reservation is on /chat/completions).
 * `tests/serverContractParity.test.ts` flips to shape-checking once openapi.yaml publishes the path.
 * Canon: root docs/audits/ENGINE-SERVER-BOUNDARY-AUDIT-2026-09-12.md (B-1/B-2), S67-3.
 */
export const LLM_USAGE_TOKEN_PATH = '/api/llm/usage-tokens'
export const LLM_USAGE_SCOPE = ['llm.tokens'] as const
/** Re-issue well before expiry so a request never carries a token that dies in flight. */
export const LLM_USAGE_TOKEN_REFRESH_MARGIN_MS = 30_000

export interface LlmUsageToken {
  readonly token: string
  readonly expiresAtMs: number
}

/** Mirrors the Commercial `LlmUsageToken` schema (exactly these 4 fields; not openapi-app `UsageToken`). */
export function parseLlmUsageToken(body: unknown, nowMs: number): LlmUsageToken | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null
  const record = body as Record<string, unknown>
  if (typeof record.token !== 'string' || record.token.length === 0) return null
  if (record.token_type !== 'Bearer') return null
  if (!Array.isArray(record.usage_scope) || !record.usage_scope.includes(LLM_USAGE_SCOPE[0])) return null
  if (typeof record.expires_at !== 'string') return null
  const expiresAtMs = Date.parse(record.expires_at)
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs) return null
  return { token: record.token, expiresAtMs }
}

export function llmUsageTokenFresh(token: LlmUsageToken, nowMs: number): boolean {
  return token.expiresAtMs - nowMs > LLM_USAGE_TOKEN_REFRESH_MARGIN_MS
}
