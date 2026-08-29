#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')
const args = new Map(process.argv.slice(2).map((arg) => {
  const index = arg.indexOf('=')
  if (!arg.startsWith('--') || index < 3) throw new Error(`invalid argument: ${arg}`)
  return [arg.slice(2, index), arg.slice(index + 1)]
}))
const presentationPath = resolve(args.get('presentation') ??
  resolve(ROOT, 'src/shared/billing/personal-billing-presentation.json'))
const sourcePath = resolve(args.get('source') ??
  resolve(ROOT, 'src/shared/billing/personal-billing-source-catalog.json'))
const now = new Date(args.get('now') ?? Date.now())
const KINDS = new Set(['commercial_transactions', 'terms', 'privacy', 'refund_policy'])
const LIFETIME_MS = 90 * 86_400_000

const sha256 = (value) => createHash('sha256').update(value).digest('hex')
const parse = (path) => JSON.parse(readFileSync(path, 'utf8'))
const fail = (reason) => {
  process.stderr.write(`NG: Personal billing artifact: ${reason}\n`)
  process.exit(1)
}

try {
  const presentation = parse(presentationPath)
  const source = parse(sourcePath)
  if (presentation.schema_version !== 1 || source.schema_version !== 1 ||
    presentation.source_catalog_version !== source.catalog_version ||
    presentation.source_catalog_sha256 !== sha256(JSON.stringify(source))) fail('source hash/version mismatch')
  const generatedAt = Date.parse(presentation.generated_at)
  const expiresAt = Date.parse(presentation.expires_at)
  if (!Number.isFinite(generatedAt) || !Number.isFinite(expiresAt) ||
    expiresAt - generatedAt !== LIFETIME_MS || !Number.isFinite(now.getTime()) || now.getTime() > expiresAt) {
    fail('invalid or expired 90-day window')
  }
  if (presentation.reference_only !== true ||
    JSON.stringify(presentation.display_metadata) !== JSON.stringify(source.display_metadata) ||
    !Array.isArray(presentation.legal_documents) || presentation.legal_documents.length !== 4 ||
    !Array.isArray(source.legal_documents) || source.legal_documents.length !== 4) fail('invalid catalog shape')
  const sourceByKind = new Map(source.legal_documents.map((document) => [document.kind, document]))
  const seen = new Set()
  for (const document of presentation.legal_documents) {
    const authority = sourceByKind.get(document.kind)
    if (!KINDS.has(document.kind) || seen.has(document.kind) || !authority ||
      document.version !== authority.version || typeof authority.body !== 'string' ||
      document.sha256 !== sha256(authority.body)) fail('legal document mismatch')
    seen.add(document.kind)
  }
  if (seen.size !== KINDS.size || [...KINDS].some((kind) => !seen.has(kind))) fail('legal kind set mismatch')
  process.stdout.write('OK: Personal billing artifact hash/90-day/legal authority verified\n')
} catch (error) {
  fail(error instanceof Error ? error.message : 'unreadable artifact')
}
