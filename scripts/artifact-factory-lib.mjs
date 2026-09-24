import { createHash } from 'node:crypto'
import {
  closeSync,
  constants,
  copyFileSync,
  cpSync,
  existsSync,
  fsyncSync,
  lstatSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  lutimesSync,
  writeFileSync,
  writeSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { spawnSync } from 'node:child_process'
import { assertNinjaMicPackageRelease } from './check-ninjamic-release.mjs'

const SHA256 = /^[a-f0-9]{64}$/u
const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u
const MACH_O_MAGIC = new Set([
  'feedface', 'cefaedfe', 'feedfacf', 'cffaedfe',
  'cafebabe', 'bebafeca', 'cafebabf', 'bfbafeca'
])
const EXACT_ENTITLEMENTS = [
  'com.apple.security.cs.allow-jit',
  'com.apple.security.cs.allow-unsigned-executable-memory',
  'com.apple.security.cs.disable-library-validation',
  'com.apple.security.device.audio-input',
  'com.apple.security.personal-information.addressbook',
  'com.apple.security.personal-information.calendars'
]
const PUBLIC_RESULT_FIELDS = Object.freeze({
  app: ['action', 'resultStatus', 'signingProfileId', 'inputArtifactSha256', 'outputArtifactSha256', 'identityClass', 'teamId', 'bundleId', 'designatedRequirementSha256', 'signableSetSha256', 'hardenedRuntime', 'secureTimestamp', 'entitlementsPolicy', 'entitlementsSha256', 'decodedEntitlementsSetSha256', 'microphoneUsageDescriptionSha256', 'deepStrictVerified'],
  dmg: ['action', 'resultStatus', 'signingProfileId', 'inputArtifactSha256', 'outputArtifactSha256', 'identityClass', 'teamId', 'hardenedRuntime', 'secureTimestamp', 'entitlementsPolicy', 'entitlementsSha256', 'strictVerified'],
  notary: ['action', 'resultStatus', 'submittedArtifactSha256', 'submissionIdSha256', 'notaryStatus', 'notaryLogSha256', 'notaryReceiptSha256', 'acceptedAt'],
  store: ['action', 'resultStatus', 'objectKey', 'createOutcome', 'expectedSha256', 'expectedByteLength', 'providerEtagSha256', 'storeReceiptSha256', 'conditionalCreate', 'overwriteAttemptCount', 'existingObjectByteEqual']
})

export const FACTORY_PROFILES = Object.freeze({
  personal: Object.freeze({
    commandId: 'E-artifact-factory-personal',
    artifactSlug: 'personal',
    releaseProfile: 'personal-invite',
    domain: 'personal',
    edition: 'personal',
    unsignedAppId: 'unsignedPersonalApp',
    signedAppInputName: 'unsignedPersonalApp',
    signedAppOutputName: 'signed-personal-app',
    sbomId: 'personalSbom',
    unsignedDmgId: 'unsignedPersonalDmg',
    signedDmgInputName: 'unsignedPersonalDmg',
    signedDmgOutputName: 'signed-personal-dmg',
    notaryDmgInputName: 'signedPersonalDmg',
    terminalDmgId: 'personalDmg',
    terminalSbomId: 'sbom',
    publishDmgReceiptName: 'personal-dmg-store-receipt'
  }),
  'commercial-sandbox': Object.freeze({
    commandId: 'E-artifact-factory-commercial-sandbox',
    artifactSlug: 'commercial-sandbox',
    releaseProfile: 'initial',
    domain: 'commercialSandbox',
    edition: 'commercial',
    unsignedAppId: 'unsignedCommercialSandboxApp',
    signedAppInputName: 'unsignedCommercialSandboxApp',
    signedAppOutputName: 'signed-commercial-sandbox-app',
    sbomId: 'commercialSandboxSbom',
    unsignedDmgId: 'unsignedCommercialSandboxDmg',
    signedDmgInputName: 'unsignedCommercialSandboxDmg',
    signedDmgOutputName: 'signed-commercial-sandbox-dmg',
    notaryDmgInputName: 'signedCommercialSandboxDmg',
    terminalDmgId: 'commercialSandboxDmg',
    terminalSbomId: 'commercialSandboxSbom',
    publishDmgReceiptName: 'commercial-sandbox-dmg-store-receipt'
  }),
  'commercial-live': Object.freeze({
    commandId: 'E-artifact-factory-commercial-live',
    artifactSlug: 'commercial-live',
    releaseProfile: 'commercial-live-initial',
    domain: 'commercialLive',
    edition: 'commercial',
    unsignedAppId: 'unsignedCommercialLiveApp',
    signedAppInputName: 'unsignedCommercialLiveApp',
    signedAppOutputName: 'signed-commercial-live-app',
    sbomId: 'commercialLiveSbom',
    unsignedDmgId: 'unsignedCommercialLiveDmg',
    signedDmgInputName: 'unsignedCommercialLiveDmg',
    signedDmgOutputName: 'signed-commercial-live-dmg',
    notaryDmgInputName: 'signedCommercialLiveDmg',
    terminalDmgId: 'commercialLiveDmg',
    terminalSbomId: 'commercialLiveSbom',
    publishDmgReceiptName: 'commercial-live-dmg-store-receipt'
  }),
  'commercial-100': Object.freeze({
    commandId: 'E-artifact-factory-commercial-100',
    artifactSlug: 'commercial-100',
    releaseProfile: 'commercial-100',
    domain: 'commercial100',
    edition: 'commercial',
    unsignedAppId: 'unsignedCommercial100App',
    signedAppInputName: 'unsignedCommercial100App',
    signedAppOutputName: 'signed-commercial-100-app',
    sbomId: 'commercial100Sbom',
    unsignedDmgId: 'unsignedCommercial100Dmg',
    signedDmgInputName: 'unsignedCommercial100Dmg',
    signedDmgOutputName: 'signed-commercial-100-dmg',
    notaryDmgInputName: 'signedCommercial100Dmg',
    terminalDmgId: 'commercial100Dmg',
    terminalSbomId: 'commercial100Sbom',
    publishDmgReceiptName: 'commercial-100-dmg-store-receipt'
  })
})

export const FACTORY_STAGES = Object.freeze([
  'build', 'sign-app', 'assemble-dmg', 'sign-dmg',
  'notarize-dmg', 'staple-verify-dmg', 'publish'
])

export class ArtifactFactoryError extends Error {
  constructor(message, exitCode = 64) {
    super(message)
    this.exitCode = exitCode
  }
}

function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])]))
  }
  return value
}

export const canonicalString = (value) => JSON.stringify(sorted(value))
export const sha256Bytes = (bytes) => createHash('sha256').update(bytes).digest('hex')
export const sha256File = (path) => sha256Bytes(readFileSync(path))
export const artifactTimestamp = (instant = new Date()) => instant.toISOString()
const now = () => artifactTimestamp()

function requireSha(value, label) {
  if (!SHA256.test(value ?? '')) throw new ArtifactFactoryError(`${label} must be lowercase sha256`)
  return value
}

function requireRegular(path, label) {
  if (!path || !existsSync(path)) throw new ArtifactFactoryError(`${label} is missing`)
  const info = lstatSync(path)
  if (!info.isFile() || info.isSymbolicLink()) throw new ArtifactFactoryError(`${label} must be a physical file`)
}

function requireDirectory(path, label) {
  if (!path || !existsSync(path)) throw new ArtifactFactoryError(`${label} is missing`)
  const info = lstatSync(path)
  if (!info.isDirectory() || info.isSymbolicLink()) throw new ArtifactFactoryError(`${label} must be a physical directory`)
}

function run(command, args, options = {}) {
  const completed = spawnSync(command, args, { encoding: 'utf8', ...options })
  if (completed.status !== 0) {
    const detail = `${completed.stderr ?? ''}${completed.stdout ?? ''}`.trim()
    throw new ArtifactFactoryError(`${basename(command)} failed${detail ? `: ${detail}` : ''}`, 1)
  }
  return completed
}

function modeString(info) {
  return (info.mode & 0o777).toString(8).padStart(4, '0')
}

function validateLogicalName(name) {
  if (name.normalize('NFC') !== name || name === '.' || name === '..' || /[\0/\\]/u.test(name)) {
    throw new ArtifactFactoryError(`non-canonical tree path component: ${name}`)
  }
}

export function directoryTreeManifest(root) {
  const absolute = resolve(root)
  requireDirectory(absolute, 'directory-tree-v1 root')
  const canonicalRoot = realpathSync(absolute)
  const rootInfo = lstatSync(absolute)
  if (modeString(rootInfo) !== '0755' || rootInfo.mtimeMs !== 0) {
    throw new ArtifactFactoryError('directory-tree-v1 root metadata is not normalized')
  }
  const entries = []
  const symlinks = new Map()
  const walk = (directory, prefix = '') => {
    for (const name of readdirSync(directory)) {
      validateLogicalName(name)
      const child = join(directory, name)
      const logical = prefix ? `${prefix}/${name}` : name
      const info = lstatSync(child)
      const mode = modeString(info)
      if (info.isDirectory() && !info.isSymbolicLink()) {
        if (mode !== '0755' || info.mtimeMs !== 0) throw new ArtifactFactoryError(`directory metadata rejected: ${logical}`)
        entries.push({ path: logical, kind: 'directory', mode })
        walk(child, logical)
      } else if (info.isFile() && !info.isSymbolicLink()) {
        if (!['0644', '0755'].includes(mode) || info.mtimeMs !== 0 || info.nlink !== 1) {
          throw new ArtifactFactoryError(`file metadata rejected: ${logical}`)
        }
        entries.push({
          path: logical, kind: 'file', mode, length: info.size, sha256: sha256File(child)
        })
      } else if (info.isSymbolicLink()) {
        const target = readlinkSync(child)
        if (!target || target.normalize('NFC') !== target || isAbsolute(target) ||
          target.replaceAll('\\', '/').split('/').some((part) => !part || part === '.' || part === '..')) {
          throw new ArtifactFactoryError(`unsafe symlink target: ${logical}`)
        }
        const resolved = resolve(dirname(child), target)
        const lexicalTarget = relative(absolute, resolved)
        if (lexicalTarget === '..' || lexicalTarget.startsWith(`..${sep}`) || isAbsolute(lexicalTarget)) {
          throw new ArtifactFactoryError(`escaping/dangling symlink: ${logical}`)
        }
        let canonicalTarget
        try { canonicalTarget = realpathSync(resolved) } catch {
          throw new ArtifactFactoryError(`escaping/dangling symlink: ${logical}`)
        }
        const contained = relative(canonicalRoot, canonicalTarget)
        if (contained === '..' || contained.startsWith(`..${sep}`) || isAbsolute(contained)) {
          throw new ArtifactFactoryError(`escaping/dangling symlink: ${logical}`)
        }
        const relativeTarget = contained.split(sep).join('/')
        symlinks.set(logical, relativeTarget)
        entries.push({ path: logical, kind: 'symlink', mode: '0755', target })
      } else {
        throw new ArtifactFactoryError(`special tree entry rejected: ${logical}`)
      }
    }
  }
  walk(absolute)
  const paths = new Set(entries.map((entry) => entry.path))
  for (const [start, first] of symlinks) {
    let current = first
    const seen = new Set([start])
    for (let depth = 0; depth <= 32; depth++) {
      if (!paths.has(current)) throw new ArtifactFactoryError(`symlink target absent from tree: ${start}`)
      if (!symlinks.has(current)) break
      if (seen.has(current) || depth === 32) throw new ArtifactFactoryError(`symlink cycle/depth rejected: ${start}`)
      seen.add(current)
      current = symlinks.get(current)
    }
  }
  entries.sort((left, right) => Buffer.compare(Buffer.from(left.path), Buffer.from(right.path)))
  return { schemaVersion: '1.0.0', entries }
}

export function artifactDescriptor(path, artifactKind) {
  const absolute = resolve(path)
  if (artifactKind === 'directory-tree-v1') {
    const manifest = directoryTreeManifest(absolute)
    return { path: absolute, sha256: sha256Bytes(Buffer.from(canonicalString(manifest))), artifactKind }
  }
  requireRegular(absolute, 'artifact')
  return { path: absolute, sha256: sha256File(absolute), artifactKind: 'file' }
}

export function verifyArtifact(path, sha256, artifactKind) {
  requireSha(sha256, 'artifact hash')
  const actual = artifactDescriptor(path, artifactKind)
  if (actual.sha256 !== sha256) throw new ArtifactFactoryError(`artifact hash mismatch: ${path}`, 1)
  return actual
}

function normalizeTree(root) {
  const visit = (path) => {
    const info = lstatSync(path)
    if (info.isSymbolicLink()) {
      try { lutimesSync(path, 0, 0) } catch { /* macOS symlink timestamp is not part of v1 */ }
      return
    }
    if (info.isDirectory()) {
      for (const child of readdirSync(path)) visit(join(path, child))
      run('/bin/chmod', ['0755', path])
    } else if (info.isFile()) {
      const executable = (info.mode & 0o111) !== 0
      run('/bin/chmod', [executable ? '0755' : '0644', path])
    }
    utimesSync(path, 0, 0)
  }
  run('/usr/bin/xattr', ['-cr', root])
  visit(root)
}

function copyTreeNoReplace(source, destination) {
  if (existsSync(destination)) throw new ArtifactFactoryError(`output already exists: ${destination}`)
  mkdirSync(dirname(destination), { recursive: true })
  cpSync(source, destination, {
    recursive: true,
    dereference: false,
    verbatimSymlinks: true,
    errorOnExist: true
  })
  normalizeTree(destination)
}

function parsePlist(path) {
  requireRegular(path, 'plist')
  const parsed = run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', path])
  try { return JSON.parse(parsed.stdout) } catch { throw new ArtifactFactoryError(`invalid plist: ${path}`) }
}

function isMachO(path) {
  try { return MACH_O_MAGIC.has(readFileSync(path).subarray(0, 4).toString('hex')) } catch { return false }
}

export function appPackagingEntries(appPath) {
  const root = resolve(appPath)
  requireDirectory(root, 'unsigned app')
  const containers = [{ path: root, relativePath: '.', kind: 'root-app' }]
  const files = []
  const suffixKind = { '.app': 'nested-app', '.xpc': 'xpc', '.appex': 'appex', '.framework': 'framework' }
  const walk = (directory) => {
    for (const name of readdirSync(directory)) {
      const child = resolve(directory, name)
      const info = lstatSync(child)
      if (info.isSymbolicLink()) continue
      const logical = relative(root, child).split(sep).join('/').normalize('NFC')
      if (info.isDirectory()) {
        const suffix = Object.keys(suffixKind).find((candidate) => name.endsWith(candidate))
        if (suffix) containers.push({ path: child, relativePath: logical, kind: suffixKind[suffix] })
        walk(child)
      } else if (info.isFile()) files.push({ path: child, relativePath: logical })
    }
  }
  walk(root)
  const ownedPrimary = new Set()
  const physicalOwners = new Map()
  const registerPrimary = (container, executable) => {
    const target = resolve(executable)
    const contained = relative(container.path, target)
    if (contained === '..' || contained.startsWith(`..${sep}`) || isAbsolute(contained) ||
      !existsSync(target) || lstatSync(target).isSymbolicLink() || !lstatSync(target).isFile() ||
      (lstatSync(target).mode & 0o111) === 0 || !isMachO(target)) {
      throw new ArtifactFactoryError(`container primary missing: ${container.relativePath}`)
    }
    const physical = realpathSync(target)
    if (physicalOwners.has(physical)) throw new ArtifactFactoryError('container primary has multiple owners')
    physicalOwners.set(physical, container.relativePath)
    ownedPrimary.add(relative(root, physical).split(sep).join('/'))
  }
  for (const container of containers) {
    if (container.kind === 'framework') {
      const candidates = []
      for (const file of files.filter((entry) => entry.path.startsWith(`${container.path}${sep}`) && /(?:^|\/)Info\.plist$/u.test(entry.relativePath))) {
        const info = parsePlist(file.path)
        if (typeof info.CFBundleExecutable !== 'string' || /[/\\]/u.test(info.CFBundleExecutable)) continue
        for (const candidate of [resolve(container.path, info.CFBundleExecutable), resolve(dirname(dirname(file.path)), info.CFBundleExecutable)]) {
          if (existsSync(candidate) && lstatSync(candidate).isFile() && !lstatSync(candidate).isSymbolicLink() && isMachO(candidate)) {
            candidates.push(realpathSync(candidate))
          }
        }
      }
      const unique = [...new Set(candidates)]
      if (unique.length !== 1) throw new ArtifactFactoryError(`framework primary exact-one rejected: ${container.relativePath}`)
      registerPrimary(container, unique[0])
    } else {
      const info = parsePlist(resolve(container.path, 'Contents/Info.plist'))
      if (typeof info.CFBundleExecutable !== 'string' || !info.CFBundleExecutable || /[/\\]/u.test(info.CFBundleExecutable)) {
        throw new ArtifactFactoryError(`CFBundleExecutable rejected: ${container.relativePath}`)
      }
      registerPrimary(container, resolve(container.path, 'Contents/MacOS', info.CFBundleExecutable))
    }
  }
  const entries = containers.map((container) => ({
    path: container.relativePath,
    kind: container.kind,
    entitlementMode: ['root-app', 'nested-app', 'xpc', 'appex'].includes(container.kind) ? 'exact-profile' : 'none',
    inputSha256: artifactDescriptor(container.path, 'directory-tree-v1').sha256
  }))
  for (const file of files) {
    if (ownedPrimary.has(file.relativePath)) continue
    const isLibraryLeaf = ['.dylib', '.node'].some((suffix) => file.relativePath.endsWith(suffix))
    if (!isMachO(file.path) && !isLibraryLeaf) continue
    // S52-8: 単体実行ヘルパー(audio-feed/audio-record/audio-tap等)はappと同じ
    // entitlementsで署名する。Hardened Runtime+entitlements空のヘルパーはtccdが
    // プロンプトなしでマイクを拒否する(S40-1実地事故と同クラス。ローカル署名経路
    // finalize-signature.shの--deepは全ネストへ同plistを塗るため開発機では露見しない)。
    // ライブラリ(.dylib/.node)はentitlementsの適用対象外なので従来どおり空
    entries.push({
      path: file.relativePath, kind: 'mach-o-leaf',
      entitlementMode: isLibraryLeaf ? 'none' : 'exact-profile',
      inputSha256: sha256File(file.path)
    })
  }
  const rank = { 'mach-o-leaf': 0, framework: 1, xpc: 2, appex: 3, 'nested-app': 4 }
  const depth = (path) => path === '.' ? 0 : path.split('/').length
  entries.sort((left, right) => {
    if (left.path === '.') return 1
    if (right.path === '.') return -1
    return depth(right.path) - depth(left.path) ||
      (rank[left.kind] ?? Number.MAX_SAFE_INTEGER) - (rank[right.kind] ?? Number.MAX_SAFE_INTEGER) ||
      Buffer.compare(Buffer.from(left.path), Buffer.from(right.path))
  })
  return entries.map((entry, index) => ({ ...entry, signOrder: index + 1 }))
}

function parseArgs(argv) {
  const values = new Map()
  const flags = new Set()
  for (let index = 0; index < argv.length; index++) {
    const key = argv[index]
    if (!key.startsWith('--')) throw new ArtifactFactoryError(`unexpected positional argument: ${key}`)
    if (values.has(key) || flags.has(key)) throw new ArtifactFactoryError(`duplicate argument: ${key}`)
    const next = argv[index + 1]
    if (next !== undefined && !next.startsWith('--')) {
      values.set(key, next)
      index++
    } else flags.add(key)
  }
  return { values, flags }
}

function exactArgs(parsed, valueNames, flagNames) {
  const actual = [...parsed.values.keys(), ...parsed.flags].sort()
  const expected = [...valueNames, ...flagNames].sort()
  if (canonicalString(actual) !== canonicalString(expected)) {
    throw new ArtifactFactoryError(`argument set mismatch: ${actual.join(',')}`)
  }
}

const CONTEXT_VALUES = [
  '--artifact-command-id', '--artifact-step-index', '--artifact-release-profile',
  '--artifact-domain', '--workspace-manifest', '--toolchain-manifest'
]

const STAGE_ARGUMENTS = Object.freeze({
  build: {
    values: ['--release-profile', '--domain', '--app-entitlements', '--embedded-pkg', '--embedded-pkg-sha256', '--emit-signing-input-descriptor', '--emit-app-packaging-manifest'],
    flags: ['--json']
  },
  'sign-app': {
    values: ['--unsigned-app', '--unsigned-app-sha256', '--expected-team-id', '--signing-profile-id', '--entitlements', '--entitlements-sha256', '--packaging-manifest', '--packaging-manifest-sha256'],
    flags: ['--require-signable-set-exact', '--require-entitlements-exact', '--require-hardened-runtime', '--require-secure-timestamp', '--require-microphone-usage-description', '--verify-deep-strict', '--json']
  },
  'assemble-dmg': {
    values: ['--signed-app', '--signed-app-sha256', '--signed-app-artifact-kind', '--embedded-pkg', '--embedded-pkg-sha256', '--sbom', '--sbom-sha256'],
    flags: ['--json']
  },
  'sign-dmg': {
    values: ['--unsigned-dmg', '--unsigned-dmg-sha256', '--expected-team-id', '--signing-profile-id', '--entitlements-policy'],
    flags: ['--require-secure-timestamp', '--json']
  },
  'notarize-dmg': {
    values: ['--signed-dmg', '--signed-dmg-sha256', '--signed-dmg-artifact-kind'], flags: ['--json']
  },
  'staple-verify-dmg': {
    values: ['--signed-dmg', '--signed-dmg-sha256', '--notary-receipt', '--notary-receipt-sha256', '--notary-receipt-artifact-kind'],
    flags: ['--emit-staple-verification-receipt', '--json']
  },
  publish: {
    values: ['--stapled-dmg', '--stapled-dmg-sha256', '--signed-pre-staple-dmg', '--signed-pre-staple-dmg-sha256', '--sbom', '--sbom-sha256', '--artifact-id', '--additional-artifact-id', '--immutable-store-uri', '--store-key-policy', '--release-profile', '--publish-mode', '--staple-verification-receipt', '--staple-verification-receipt-sha256'],
    flags: ['--json']
  }
})

export function parseFactoryInvocation(argv) {
  const fixtureMode = argv[0] === '--fixture-effect-zero'
  if (fixtureMode) argv = argv.slice(1)
  if (argv[0] !== '--factory-profile' || !(argv[1] in FACTORY_PROFILES) || !FACTORY_STAGES.includes(argv[2])) {
    throw new ArtifactFactoryError('usage: --factory-profile personal|commercial-sandbox|commercial-live|commercial-100 <stage> ...')
  }
  const profileKey = argv[1]
  const profile = FACTORY_PROFILES[profileKey]
  const stage = argv[2]
  const parsed = parseArgs(argv.slice(3))
  exactArgs(parsed, [...CONTEXT_VALUES, ...STAGE_ARGUMENTS[stage].values], STAGE_ARGUMENTS[stage].flags)
  const value = (name) => {
    const found = parsed.values.get(name)
    if (found === undefined) throw new ArtifactFactoryError(`missing ${name}`)
    return found
  }
  const stepIndex = Number(value('--artifact-step-index'))
  if (value('--artifact-command-id') !== profile.commandId || stepIndex !== FACTORY_STAGES.indexOf(stage) ||
    value('--artifact-release-profile') !== profile.releaseProfile ||
    value('--artifact-domain') !== profile.domain) throw new ArtifactFactoryError('artifact context mismatch')
  if (stage === 'build' && (value('--release-profile') !== profile.releaseProfile || value('--domain') !== profile.domain ||
    value('--emit-signing-input-descriptor') !== 'appEntitlements' || value('--emit-app-packaging-manifest') !== 'appPackagingManifest')) {
    throw new ArtifactFactoryError('build profile/output descriptor mismatch')
  }
  if (stage === 'publish' && (value('--artifact-id') !== profile.terminalDmgId || value('--additional-artifact-id') !== 'sbom' ||
    value('--release-profile') !== profile.releaseProfile || value('--store-key-policy') !== 'content-addressed-v0.3-profile-artifact-sha256' ||
    value('--publish-mode') !== 'immutable-no-replace')) throw new ArtifactFactoryError('publish policy mismatch')
  return { profileKey, profile, stage, stepIndex, value, flags: parsed.flags, fixtureMode }
}

export function loadArtifactContext(invocation) {
  const workspacePath = resolve(invocation.value('--workspace-manifest'))
  const toolchainPath = resolve(invocation.value('--toolchain-manifest'))
  requireRegular(workspacePath, 'WorkspaceManifest')
  requireRegular(toolchainPath, 'ToolchainManifest')
  let workspace
  let toolchain
  try {
    workspace = JSON.parse(readFileSync(workspacePath, 'utf8'))
    toolchain = JSON.parse(readFileSync(toolchainPath, 'utf8'))
  } catch { throw new ArtifactFactoryError('workspace/toolchain manifest JSON rejected') }
  const keys = Object.keys(workspace?.workspaces ?? {}).sort()
  if (canonicalString(keys) !== canonicalString(['drivers', 'engine', 'root', 'server']) ||
    keys.some((key) => !/^[a-f0-9]{40,64}$/u.test(workspace.workspaces[key]?.commitSha ?? '')) ||
    !toolchain || typeof toolchain !== 'object' || Array.isArray(toolchain)) {
    throw new ArtifactFactoryError('workspace/toolchain manifest shape rejected')
  }
  return {
    commandId: invocation.profile.commandId,
    stepIndex: invocation.stepIndex,
    releaseProfile: invocation.profile.releaseProfile,
    domain: invocation.profile.domain,
    components: Object.fromEntries(keys.map((key) => [key, workspace.workspaces[key].commitSha])),
    workspace,
    workspacePath,
    workspaceManifestSha256: sha256File(workspacePath),
    toolchainSha256: sha256File(toolchainPath),
    startedAt: now()
  }
}

function closedWorkspaceRelativePath(value, label) {
  if (typeof value !== 'string' || value.length === 0 || isAbsolute(value)) {
    throw new ArtifactFactoryError(`${label} workspace path is invalid`)
  }
  const parts = value.split('/')
  if (parts.some((part) => part.length === 0 || part === '.' || part === '..')) {
    throw new ArtifactFactoryError(`${label} workspace path is invalid`)
  }
  return parts
}

/** @param {NodeJS.ProcessEnv} baseEnvironment */
export function commercial100AuthorityEnvironment(workspace, engineWorkspaceRoot, baseEnvironment = {}) {
  const authorityKeys = [
    'JIDO_COMMERCIAL_ROOT_AUTHORITY_PATH',
    'JIDO_COMMERCIAL_ROOT_AUTHORITY_SHA256',
    'JIDO_COMMERCIAL_SERVER_AUTHORITY_PATH',
    'JIDO_COMMERCIAL_SERVER_AUTHORITY_SHA256'
  ]
  if (authorityKeys.some((key) => Object.hasOwn(baseEnvironment, key))) {
    return { ...baseEnvironment }
  }

  const engineParts = closedWorkspaceRelativePath(workspace?.workspaces?.engine?.path, 'engine')
  const productRoot = resolve(engineWorkspaceRoot, ...engineParts.map(() => '..'))
  const expectedEngineRoot = resolve(productRoot, ...engineParts)
  requireDirectory(engineWorkspaceRoot, 'engine workspace root')
  requireDirectory(expectedEngineRoot, 'WorkspaceManifest engine root')
  if (realpathSync(engineWorkspaceRoot) !== realpathSync(expectedEngineRoot)) {
    throw new ArtifactFactoryError('WorkspaceManifest engine root does not match artifact factory cwd')
  }

  const rootParts = closedWorkspaceRelativePath(workspace?.workspaces?.root?.path, 'root')
  const serverParts = closedWorkspaceRelativePath(workspace?.workspaces?.server?.path, 'server')
  const rootAuthorityPath = resolve(productRoot, ...rootParts, 'docs/planning/RELEASE-ENVIRONMENT-0.3.json')
  const serverAuthorityPath = resolve(productRoot, ...serverParts, 'packages/core/config/commercial-live-public-authority.json')
  requireRegular(rootAuthorityPath, 'Commercial root authority')
  requireRegular(serverAuthorityPath, 'Commercial server authority')

  return {
    ...baseEnvironment,
    JIDO_COMMERCIAL_ROOT_AUTHORITY_PATH: rootAuthorityPath,
    JIDO_COMMERCIAL_ROOT_AUTHORITY_SHA256: sha256File(rootAuthorityPath),
    JIDO_COMMERCIAL_SERVER_AUTHORITY_PATH: serverAuthorityPath,
    JIDO_COMMERCIAL_SERVER_AUTHORITY_SHA256: sha256File(serverAuthorityPath)
  }
}

function fsyncParent(path) {
  const handle = openSync(dirname(path), 'r')
  try { fsyncSync(handle) } finally { closeSync(handle) }
}

export function writeCanonicalNoReplace(path, value) {
  const absolute = resolve(path)
  mkdirSync(dirname(absolute), { recursive: true })
  const temporary = join(dirname(absolute), `.${basename(absolute)}.${process.pid}.tmp`)
  let handle
  try {
    handle = openSync(temporary, 'wx', 0o600)
    writeSync(handle, canonicalString(value))
    fsyncSync(handle)
    closeSync(handle)
    handle = undefined
    try {
      // link(2) is the no-replace publication point. rename(2) would replace an
      // existing result and an open/unlink/rename sequence has a race window.
      linkSync(temporary, absolute)
    } catch (error) {
      if (error?.code === 'EEXIST') throw new ArtifactFactoryError(`atomic result already exists: ${absolute}`)
      throw error
    }
    unlinkSync(temporary)
    fsyncParent(absolute)
  } finally {
    if (handle !== undefined) try { closeSync(handle) } catch { /* closed */ }
    try { unlinkSync(temporary) } catch { /* published or absent */ }
  }
}

export function artifactStepResult(context, metrics) {
  return {
    schemaVersion: '1.0.0',
    schemaRef: 'ArtifactStepResult/v1',
    commandId: context.commandId,
    stepIndex: context.stepIndex,
    releaseProfile: context.releaseProfile,
    domain: context.domain,
    components: context.components,
    toolchainSha256: context.toolchainSha256,
    startedAt: context.startedAt,
    finishedAt: now(),
    metrics
  }
}

function frameRead(fd) {
  const readFull = (length) => {
    const bytes = Buffer.alloc(length)
    let offset = 0
    while (offset < length) {
      const amount = readSync(fd, bytes, offset, length - offset)
      if (amount <= 0) throw new ArtifactFactoryError('broker frame EOF', 1)
      offset += amount
    }
    return bytes
  }
  const length = readFull(4).readUInt32BE(0)
  if (length < 1 || length > 65_536) throw new ArtifactFactoryError('broker frame length rejected', 1)
  const raw = readFull(length)
  let value
  try { value = JSON.parse(raw.toString('utf8')) } catch { throw new ArtifactFactoryError('broker JSON rejected', 1) }
  if (!Buffer.from(canonicalString(value)).equals(raw)) throw new ArtifactFactoryError('broker JSON is noncanonical', 1)
  return value
}

function frameWrite(fd, value) {
  const body = Buffer.from(canonicalString(value))
  if (body.length < 1 || body.length > 65_536) throw new ArtifactFactoryError('broker request frame length rejected')
  const header = Buffer.alloc(4)
  header.writeUInt32BE(body.length)
  for (const bytes of [header, body]) {
    let offset = 0
    while (offset < bytes.length) offset += writeSync(fd, bytes, offset, bytes.length - offset)
  }
}

function exactKeys(value, expected, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    canonicalString(Object.keys(value).sort()) !== canonicalString([...expected].sort())) {
    throw new ArtifactFactoryError(`${label} closed shape rejected`, 1)
  }
}

function validateHello(hello, context) {
  exactKeys(hello, ['schemaVersion', 'sessionId', 'subject', 'runId', 'commandId', 'stepIndex', 'brokerExecutableSha256', 'executionManifestSha256'], 'broker hello')
  const ceremony = hello.subject?.subjectType === 'InitialPaidReleaseCeremonySubject/v1'
  exactKeys(hello.subject, ceremony
    ? ['phase', 'subjectType', 'commandId', 'releaseProfile', 'releaseEnvironmentSha256', 'credentialBrokerReceiptKeyRefSha256', 'ceremonyPlanSha256', 'sourceAuthoritySha256', 'shipGateSha256', 'shipReceiptSha256', 'workspaceManifestSha256', 'toolchainSha256', 'materializationAttempt', 'notarySubmitPolicy']
    : ['phase', 'releaseProfile', 'baselineApprovalSha256', 'designBundleSha256', 'releaseEnvironmentSha256', 'sourceSnapshotSha256', 'credentialBrokerReceiptKeyRefSha256', 'workspaceManifestSha256', 'toolchainSha256', 'materializationAttempt'], 'broker pre-candidate subject')
  exactKeys(hello.subject.materializationAttempt, ['attemptId', 'path', 'sha256'], 'broker materialization attempt')
  const authorityHashes = ceremony
    ? ['releaseEnvironmentSha256', 'credentialBrokerReceiptKeyRefSha256', 'ceremonyPlanSha256', 'sourceAuthoritySha256', 'shipGateSha256', 'shipReceiptSha256']
    : ['baselineApprovalSha256', 'designBundleSha256', 'releaseEnvironmentSha256', 'sourceSnapshotSha256', 'credentialBrokerReceiptKeyRefSha256']
  if (hello.schemaVersion !== '1.0.0' || !SHA256.test(hello.sessionId) || hello.commandId !== context.commandId ||
    hello.stepIndex !== context.stepIndex || hello.subject?.phase !== 'pre-candidate' ||
    hello.subject?.releaseProfile !== context.releaseProfile ||
    (ceremony && (hello.subject.commandId !== context.commandId ||
      !['commercial-live-initial', 'commercial-100'].includes(context.releaseProfile) ||
      hello.subject.notarySubmitPolicy !== 'reconcile-or-submit')) ||
    hello.subject.workspaceManifestSha256 !== context.workspaceManifestSha256 ||
    hello.subject.toolchainSha256 !== context.toolchainSha256 ||
    authorityHashes.some((field) => !SHA256.test(hello.subject[field] ?? '')) ||
    typeof hello.subject.materializationAttempt.attemptId !== 'string' ||
    typeof hello.subject.materializationAttempt.path !== 'string' ||
    !SHA256.test(hello.subject.materializationAttempt.sha256 ?? '') ||
    !SHA256.test(hello.brokerExecutableSha256 ?? '') ||
    !SHA256.test(hello.executionManifestSha256 ?? '') || !/^[a-z0-9][a-z0-9-]{0,63}$/u.test(hello.runId ?? '')) {
    throw new ArtifactFactoryError('broker hello binding rejected', 1)
  }
}

function brokerInput(name, descriptor) {
  return {
    name,
    path: descriptor.path,
    sha256: descriptor.sha256,
    byteLength: descriptor.artifactKind === 'file'
      ? statSync(descriptor.path).size
      : Buffer.byteLength(canonicalString(directoryTreeManifest(descriptor.path)))
  }
}

function consumeBroker(context, operations) {
  if (process.env.NINJAMIC_BROKER_FD !== '3') return null
  let fdInfo
  try { fdInfo = statSync('/dev/fd/3') } catch { return null }
  if (!fdInfo.isSocket()) throw new ArtifactFactoryError('NINJAMIC_BROKER_FD is not a socket', 1)
  const hello = frameRead(3)
  validateHello(hello, context)
  const subjectHash = sha256Bytes(Buffer.from(canonicalString(hello.subject)))
  const responses = []
  for (const [index, operation] of operations.entries()) {
    const base = {
      schemaVersion: '1.0.0', sessionId: hello.sessionId, subjectSha256: subjectHash,
      runId: hello.runId, stepIndex: context.stepIndex, operationSequenceU64: String(index + 1),
      operationId: operation.operationId, action: operation.action, audience: operation.audience,
      scopes: operation.scopes, inputDescriptors: operation.inputs.map(({ name, descriptor }) => brokerInput(name, descriptor))
    }
    const request = { ...base, requestDigest: sha256Bytes(Buffer.from(canonicalString(base))) }
    frameWrite(3, request)
    const response = frameRead(3)
    validateBrokerResponseEnvelope(response, {
      sessionId: hello.sessionId, runId: hello.runId, stepIndex: context.stepIndex,
      operationSequenceU64: String(index + 1), operationId: operation.operationId,
      action: operation.action, outputCount: operation.outputNames.length
    })
    for (const [outputIndex, output] of response.outputs.entries()) {
      exactKeys(output, ['name', 'path', 'sha256', 'byteLength', 'artifactKind'], 'broker output')
      if (output.name !== operation.outputNames[outputIndex] || !['file', 'directory-tree-v1'].includes(output.artifactKind) ||
        !Number.isSafeInteger(output.byteLength) || output.byteLength < 0) throw new ArtifactFactoryError('broker output binding rejected', 1)
      const verified = verifyArtifact(output.path, output.sha256, output.artifactKind)
      const length = output.artifactKind === 'file'
        ? statSync(output.path).size
        : Buffer.byteLength(canonicalString(directoryTreeManifest(output.path)))
      if (length !== output.byteLength) throw new ArtifactFactoryError('broker output length mismatch', 1)
      output.path = verified.path
    }
    verifyArtifact(response.receipt.path, response.receipt.sha256, 'file')
    operation.validatePublicResult(response.publicResult, response.outputs)
    responses.push(response)
  }
  return responses
}

/** Root CredentialBrokerResponse/v1 exact envelope consumer; exported for mutation controls. */
export function validateBrokerResponseEnvelope(response, expected) {
  exactKeys(response, ['schemaVersion', 'sessionId', 'runId', 'stepIndex', 'operationSequenceU64', 'operationId', 'action', 'outcome', 'publicResult', 'outputs', 'receipt'], 'broker response')
  if (response.schemaVersion !== '1.0.0' || response.sessionId !== expected.sessionId ||
    response.runId !== expected.runId || response.stepIndex !== expected.stepIndex ||
    response.operationSequenceU64 !== expected.operationSequenceU64 ||
    response.operationId !== expected.operationId || response.action !== expected.action ||
    response.outcome !== 'completed' || !response.publicResult || !Array.isArray(response.outputs) ||
    response.outputs.length !== expected.outputCount) throw new ArtifactFactoryError('broker response correlation rejected', 1)
  exactKeys(response.receipt, ['path', 'sha256'], 'broker receipt descriptor')
  return response
}

function resultPath() {
  const path = process.env.NINJAMIC_RESULT_PATH
  if (!path) throw new ArtifactFactoryError('NINJAMIC_RESULT_PATH is required')
  if (existsSync(path)) throw new ArtifactFactoryError('NINJAMIC_RESULT_PATH must be a new path')
  return resolve(path)
}

function outputRoot(context) {
  const root = join(dirname(resultPath()), 'artifacts')
  mkdirSync(root, { recursive: true })
  return root
}

function artifactForResult(descriptor) {
  return { path: descriptor.path, sha256: descriptor.sha256, artifactKind: descriptor.artifactKind }
}

function buildSbom(profile, context, path) {
  const lockPath = resolve('package-lock.json')
  requireRegular(lockPath, 'package-lock.json')
  const lock = JSON.parse(readFileSync(lockPath, 'utf8'))
  const components = Object.entries(lock.packages ?? {})
    .filter(([key, value]) => key && value?.name && value?.version)
    .map(([key, value]) => ({ type: 'library', name: value.name, version: value.version, bomRef: key }))
    .sort((left, right) => Buffer.compare(Buffer.from(left.bomRef), Buffer.from(right.bomRef)))
  writeCanonicalNoReplace(path, {
    bomFormat: 'CycloneDX', specVersion: '1.5', version: 1,
    metadata: { component: { type: 'application', name: 'jido-tsuyaku-kun', version: '0.1.0' },
      properties: [
        { name: 'jido:factory-command', value: context.commandId },
        { name: 'jido:release-profile', value: profile.releaseProfile },
        { name: 'jido:domain', value: profile.domain },
        { name: 'jido:package-lock-sha256', value: sha256File(lockPath) }
      ] },
    components
  })
}

function stripSignatures(appPath) {
  const candidates = []
  const walk = (path) => {
    const info = lstatSync(path)
    if (info.isSymbolicLink()) return
    if (info.isDirectory()) {
      for (const name of readdirSync(path)) walk(join(path, name))
      if (/\.(?:app|xpc|appex|framework)$/u.test(path)) candidates.push(path)
    } else if (info.isFile() && isMachO(path)) candidates.push(path)
  }
  walk(appPath)
  candidates.sort((a, b) => b.split(sep).length - a.split(sep).length)
  for (const path of candidates) spawnSync('/usr/bin/codesign', ['--remove-signature', path], { encoding: 'utf8' })
}

/**
 * S52-9: commercial-liveの配布物へ同梱するNinjaMic.pkgは、系譜sidecarが
 * distributionAllowed:true(=Developer ID Installer署名済みとしてowner承認済み)で
 * あることを要求する。現行の正準pkgはunsigned-local-preflight固定なので、この検査が
 * 無いと無署名HALドライバ入りdmgが公証段で初めて落ちる(リリース監査所見F-3)。
 * ここで落として「リリース当日にnotarizeで発覚」を「パッケージ開始時に発覚」へ前倒しする。
 */
export function assertNinjaMicPkgDistributable(pkgPath) {
  const lineagePath = `${pkgPath}.build.json`
  if (!existsSync(lineagePath)) {
    throw new ArtifactFactoryError(
      'NinjaMic.pkg lineage sidecar (.build.json) not found; commercial-live requires a distribution-approved pkg'
    )
  }
  let lineage
  try {
    lineage = JSON.parse(readFileSync(lineagePath, 'utf8'))
  } catch {
    throw new ArtifactFactoryError('NinjaMic.pkg lineage sidecar is unreadable')
  }
  if (lineage.distributionAllowed !== true) {
    throw new ArtifactFactoryError(
      'NinjaMic.pkg is not distribution-approved (distributionAllowed !== true): ' +
      'sign the pkg with a Developer ID Installer identity in the drivers repo and refresh its lineage sidecar ' +
      'before commercial-live packaging'
    )
  }
}

export function materializeNinjaMicPackage(sourcePath, expectedSha256, destinationRoot = resolve('vendor/drivers')) {
  const source = verifyArtifact(sourcePath, expectedSha256, 'file')
  if (existsSync(destinationRoot) && (!lstatSync(destinationRoot).isDirectory() || lstatSync(destinationRoot).isSymbolicLink())) {
    throw new ArtifactFactoryError('packaged driver destination is not a regular directory')
  }
  mkdirSync(destinationRoot, { recursive: true })
  const unexpected = readdirSync(destinationRoot).filter((name) => name !== 'NinjaMic.pkg')
  if (unexpected.length > 0) throw new ArtifactFactoryError('packaged driver destination contains an unowned artifact')
  const target = join(destinationRoot, 'NinjaMic.pkg')
  if (!existsSync(target)) copyFileSync(source.path, target, constants.COPYFILE_EXCL)
  const materialized = verifyArtifact(target, source.sha256, 'file')
  return materialized
}

function buildUnsignedApp(invocation, context) {
  const root = outputRoot(context)
  const appPath = join(root, `unsigned-${invocation.profile.artifactSlug}.app`)
  const fixtureApp = process.env.JIDO_ARTIFACT_FIXTURE_APP
  const ninjaMicPkg = verifyArtifact(invocation.value('--embedded-pkg'), invocation.value('--embedded-pkg-sha256'), 'file')
  if (invocation.fixtureMode) {
    if (!fixtureApp) throw new ArtifactFactoryError('fixture app is required')
    copyTreeNoReplace(fixtureApp, appPath)
  } else {
    if (invocation.profileKey === 'commercial-live') assertNinjaMicPkgDistributable(ninjaMicPkg.path)
    assertNinjaMicPackageRelease(ninjaMicPkg.path)
    let environment = {
      ...process.env,
      JIDO_EDITION: invocation.profile.edition,
      ...(invocation.profileKey === 'commercial-sandbox' ? { JIDO_COMMERCIAL_SANDBOX_ARTIFACT: '1' } : {}),
      ...(invocation.profileKey === 'commercial-live' ? { JIDO_COMMERCIAL_LIVE_ARTIFACT: '1' } : {}),
      CSC_IDENTITY_AUTO_DISCOVERY: 'false'
    }

    // S63/R27: fixture-effect-zeroだけは公開CI用。全実artifact buildは
    // rawを外部送信・出力しないOWNER-local release gateを最初に通す。
    run(process.execPath, [resolve('scripts/owner-local-corpus-gate.mjs')], {
      env: environment,
      cwd: resolve('.')
    })

    let runtimeConfigDirectory
    if (invocation.profileKey === 'personal') {
      for (const key of [
        'JIDO_COMMERCIAL_RUNTIME_RESOURCE_PATH',
        'JIDO_COMMERCIAL_ROOT_AUTHORITY_PATH',
        'JIDO_COMMERCIAL_ROOT_AUTHORITY_SHA256',
        'JIDO_COMMERCIAL_SERVER_AUTHORITY_PATH',
        'JIDO_COMMERCIAL_SERVER_AUTHORITY_SHA256',
        'JIDO_COMMERCIAL_SUPABASE_ANON_KEY'
      ]) delete environment[key]
    } else if (invocation.profileKey === 'commercial-100') {
      delete environment.JIDO_COMMERCIAL_SANDBOX_ARTIFACT
      delete environment.JIDO_COMMERCIAL_LIVE_ARTIFACT
      environment = commercial100AuthorityEnvironment(context.workspace, resolve('.'), environment)
      runtimeConfigDirectory = mkdtempSync(join(tmpdir(), 'jido-artifact-commercial-runtime-'))
      environment.JIDO_COMMERCIAL_RUNTIME_RESOURCE_PATH = join(
        runtimeConfigDirectory,
        'commercial-runtime-config.v1.json'
      )
    } else {
      delete environment.JIDO_COMMERCIAL_RUNTIME_RESOURCE_PATH
    }
    try {
      if (invocation.profileKey === 'commercial-100') {
        run(resolve('node_modules/.bin/tsx'), [
          resolve('scripts/materialize-commercial-runtime-config.ts'),
          `--output=${environment.JIDO_COMMERCIAL_RUNTIME_RESOURCE_PATH}`
        ], { env: environment, cwd: resolve('.') })
      }
      materializeNinjaMicPackage(ninjaMicPkg.path, ninjaMicPkg.sha256)
      run(process.execPath, [resolve('scripts/materialize-speaker-release-assets.mjs')], { cwd: resolve('.') })
      // S53-1/S62-4: 全11helperを単一required setから署名前にmaterializeする。
      run(process.execPath, [resolve('scripts/build-required-native-helpers.mjs')], { cwd: resolve('.') })
      const buildOutput = join(root, 'electron-builder')
      run(resolve('node_modules/.bin/electron-vite'), ['build'], { env: environment, cwd: resolve('.') })
      run(resolve('node_modules/.bin/electron-builder'), [
        '--dir', '--config', 'electron-builder.config.cjs', '--publish', 'never',
        `--config.directories.output=${buildOutput}`
      ], { env: environment, cwd: resolve('.') })
      const built = join(buildOutput, 'mac-arm64', '自動通訳くん.app')
      requireDirectory(built, 'electron-builder unsigned app')
      copyTreeNoReplace(built, appPath)
      stripSignatures(appPath)
      normalizeTree(appPath)
    } finally {
      if (runtimeConfigDirectory) rmSync(runtimeConfigDirectory, { recursive: true, force: true })
    }
  }
  const app = artifactDescriptor(appPath, 'directory-tree-v1')
  const sbomPath = join(root, `${invocation.profile.artifactSlug}-sbom.json`)
  buildSbom(invocation.profile, context, sbomPath)
  const sbom = artifactDescriptor(sbomPath, 'file')
  const entitlementsPath = resolve(invocation.value('--app-entitlements'))
  const entitlements = verifyArtifact(entitlementsPath, sha256File(entitlementsPath), 'file')
  const packagingPath = join(root, 'app-packaging-manifest.json')
  const entries = appPackagingEntries(app.path)
  writeCanonicalNoReplace(packagingPath, {
    artifactType: 'AppPackagingManifest', schemaVersion: '1.0.0', releaseProfile: context.releaseProfile,
    unsignedApp: app, entries,
    signableSetSha256: sha256Bytes(Buffer.from(canonicalString(entries))), createdAt: now()
  })
  const packaging = artifactDescriptor(packagingPath, 'file')
  return {
    inputArtifacts: { ninjaMicPkg: artifactForResult(ninjaMicPkg) },
    outputArtifacts: {
      [invocation.profile.unsignedAppId]: artifactForResult(app),
      [invocation.profile.sbomId]: artifactForResult(sbom)
    },
    signingInputs: { appEntitlements: entitlements, appPackagingManifest: packaging },
    ...(invocation.profileKey === 'personal'
      ? { publicDistributionEnabled: false, commercialCapabilityCount: 0 }
      : { realMoneyCapabilityCount: 0, liveCredentialEmbeddedCount: 0 })
  }
}

export function validateEntitlements(path) {
  const parsed = parsePlist(path)
  const keys = Object.keys(parsed).sort()
  if (canonicalString(keys) !== canonicalString(EXACT_ENTITLEMENTS) || keys.some((key) => parsed[key] !== true)) {
    throw new ArtifactFactoryError('app entitlement exact-six policy rejected')
  }
  return parsed
}

export function validateCommercial100AppBoundary(appPath, profileKey) {
  if (profileKey !== 'commercial-100') return
  const resource = join(appPath, 'Contents/Resources/commercial-runtime-config.v1.json')
  requireRegular(resource, 'Commercial100 packaged runtime config')
  if (statSync(resource).size === 0 || statSync(resource).size > 3 * 1024 * 1024) {
    throw new ArtifactFactoryError('Commercial100 packaged runtime config size rejected')
  }
  let value
  try { value = JSON.parse(readFileSync(resource, 'utf8')) } catch {
    throw new ArtifactFactoryError('Commercial100 packaged runtime config JSON rejected')
  }
  exactKeys(value, [
    'schemaVersion', 'releaseTargetId', 'rootAuthoritySha256', 'rootAuthorityBase64',
    'serverAuthoritySha256', 'serverAuthorityBase64', 'supabasePublishableKey'
  ], 'Commercial100 packaged runtime config')
  const rootBytes = Buffer.from(value.rootAuthorityBase64 ?? '', 'base64')
  const serverBytes = Buffer.from(value.serverAuthorityBase64 ?? '', 'base64')
  if (value.schemaVersion !== '1.0.0' || value.releaseTargetId !== 'commercial-100' ||
    !SHA256.test(value.rootAuthoritySha256 ?? '') || !SHA256.test(value.serverAuthoritySha256 ?? '') ||
    rootBytes.length === 0 || serverBytes.length === 0 ||
    rootBytes.toString('base64') !== value.rootAuthorityBase64 ||
    serverBytes.toString('base64') !== value.serverAuthorityBase64 ||
    sha256Bytes(rootBytes) !== value.rootAuthoritySha256 || sha256Bytes(serverBytes) !== value.serverAuthoritySha256 ||
    !/^sb_publishable_[A-Za-z0-9_-]+$/u.test(value.supabasePublishableKey ?? '')) {
    throw new ArtifactFactoryError('Commercial100 packaged runtime config hash/key rejected')
  }
  let rootAuthority
  let serverAuthority
  try {
    rootAuthority = JSON.parse(rootBytes.toString('utf8'))
    serverAuthority = JSON.parse(serverBytes.toString('utf8'))
  } catch {
    throw new ArtifactFactoryError('Commercial100 packaged authority JSON rejected')
  }
  const live = rootAuthority?.commercialLive
  const exactHttpsOrigin = (value) => {
    try {
      const parsed = new URL(value)
      return parsed.protocol === 'https:' && parsed.origin === String(value).replace(/\/$/u, '')
    } catch { return false }
  }
  const projectedFields = [
    'releaseTargetId', 'endpointClass', 'apiOrigin', 'supabaseOrigin', 'credentialIssuerId',
    'stripeAccountRef', 'providerCredentialRef', 'operatorCredentialRef', 'stripeCredentialRef'
  ]
  if (rootAuthority?.status !== 'configured' || !live || serverAuthority?.schemaVersion !== '1.0.0' ||
    live.releaseTargetId !== 'commercial-live-initial' || live.endpointClass !== 'live' ||
    live.dependencyProfileSemanticLabel !== 'commercial-sandbox-initial' || live.stripeMode !== 'live' ||
    !exactHttpsOrigin(live.apiOrigin) || !exactHttpsOrigin(live.supabaseOrigin) ||
    projectedFields.some((field) => !live[field] || serverAuthority[field] !== live[field]) ||
    serverAuthority.supabaseAnonKeySha256 !== sha256Bytes(Buffer.from(value.supabasePublishableKey))) {
    throw new ArtifactFactoryError('Commercial100 packaged authority projection rejected')
  }
  const info = parsePlist(join(appPath, 'Contents/Info.plist'))
  const packageAuthority = JSON.parse(readFileSync(resolve('package.json'), 'utf8'))
  const expectedExecutable = packageAuthority?.build?.productName
  if (typeof expectedExecutable !== 'string' || expectedExecutable.length === 0 ||
    info.CFBundleExecutable !== expectedExecutable || info.CFBundleExecutable === '.' ||
    info.CFBundleExecutable === '..' || /[/\\]/u.test(info.CFBundleExecutable)) {
    throw new ArtifactFactoryError('Commercial100 CFBundleExecutable producer binding rejected')
  }
  const executablePath = join(appPath, 'Contents/MacOS', expectedExecutable)
  if (!existsSync(executablePath) || lstatSync(executablePath).isSymbolicLink() ||
    !lstatSync(executablePath).isFile() || (lstatSync(executablePath).mode & 0o111) === 0) {
    throw new ArtifactFactoryError('Commercial100 CFBundleExecutable physical executable rejected')
  }
  const callbackTypes = info.CFBundleURLTypes
  if (!Array.isArray(callbackTypes) || callbackTypes.length !== 1 ||
    callbackTypes[0]?.CFBundleURLName !== '自動通訳くん Commercial OAuth callback' ||
    canonicalString(callbackTypes[0]?.CFBundleURLSchemes) !== canonicalString(['jidotsuyaku'])) {
    throw new ArtifactFactoryError('Commercial100 callback URL declaration rejected')
  }
}

function signApp(invocation, context) {
  if (invocation.value('--signing-profile-id') !== 'electron-app-distribution-v1') throw new ArtifactFactoryError('app signing profile rejected')
  const app = verifyArtifact(invocation.value('--unsigned-app'), invocation.value('--unsigned-app-sha256'), 'directory-tree-v1')
  const entitlements = verifyArtifact(invocation.value('--entitlements'), invocation.value('--entitlements-sha256'), 'file')
  const packaging = verifyArtifact(invocation.value('--packaging-manifest'), invocation.value('--packaging-manifest-sha256'), 'file')
  const entitlementValue = validateEntitlements(entitlements.path)
  const manifest = JSON.parse(readFileSync(packaging.path, 'utf8'))
  exactKeys(manifest, ['artifactType', 'schemaVersion', 'releaseProfile', 'unsignedApp', 'entries', 'signableSetSha256', 'createdAt'], 'AppPackagingManifest')
  exactKeys(manifest.unsignedApp, ['path', 'sha256', 'artifactKind'], 'AppPackagingManifest unsigned app')
  if (!Array.isArray(manifest.entries)) throw new ArtifactFactoryError('AppPackagingManifest entries rejected')
  for (const entry of manifest.entries) {
    exactKeys(entry, ['path', 'kind', 'entitlementMode', 'inputSha256', 'signOrder'], 'AppPackagingManifest entry')
  }
  const expectedEntries = appPackagingEntries(app.path)
  if (manifest.artifactType !== 'AppPackagingManifest' || manifest.schemaVersion !== '1.0.0' ||
    manifest.releaseProfile !== context.releaseProfile || canonicalString(manifest.unsignedApp) !== canonicalString(app) ||
    canonicalString(manifest.entries) !== canonicalString(expectedEntries) ||
    manifest.signableSetSha256 !== sha256Bytes(Buffer.from(canonicalString(expectedEntries))) ||
    !RFC3339.test(manifest.createdAt ?? '')) throw new ArtifactFactoryError('AppPackagingManifest rejected')
  const info = parsePlist(join(app.path, 'Contents/Info.plist'))
  if (typeof info.NSMicrophoneUsageDescription !== 'string' || !info.NSMicrophoneUsageDescription.trim()) {
    throw new ArtifactFactoryError('NSMicrophoneUsageDescription rejected')
  }
  validateCommercial100AppBoundary(app.path, invocation.profileKey)
  const expectedTeam = invocation.value('--expected-team-id')
  if (!expectedTeam) throw new ArtifactFactoryError('expected Team ID is required')
  const expectedDecodedEntitlementsSetSha256 = sha256Bytes(Buffer.from(canonicalString(
    expectedEntries.map((entry) => ({
      path: entry.path,
      entitlements: entry.entitlementMode === 'exact-profile' ? entitlementValue : {}
    }))
  )))
  const responses = consumeBroker(context, [{
    operationId: `codesign-${invocation.profile.artifactSlug}-app`,
    action: 'codesign-application', audience: `${context.commandId}/step-1`, scopes: ['codesign:application'],
    inputs: [
      { name: invocation.profile.signedAppInputName, descriptor: app },
      { name: 'appEntitlements', descriptor: entitlements },
      { name: 'appPackagingManifest', descriptor: packaging }
    ],
    outputNames: [invocation.profile.signedAppOutputName],
    validatePublicResult: (publicResult, outputs) => {
      exactKeys(publicResult, PUBLIC_RESULT_FIELDS.app, 'app signing public result')
      if (publicResult.action !== 'codesign-application' || publicResult.resultStatus !== 'signed-and-verified' ||
        publicResult.signingProfileId !== 'electron-app-distribution-v1' || publicResult.inputArtifactSha256 !== app.sha256 ||
        publicResult.outputArtifactSha256 !== outputs[0].sha256 || publicResult.identityClass !== 'Developer ID Application' ||
        publicResult.teamId !== expectedTeam || publicResult.bundleId !== 'com.takutsuzuki.jido-tsuyaku-kun' ||
        publicResult.hardenedRuntime !== true || publicResult.secureTimestamp !== true ||
        publicResult.entitlementsPolicy !== 'electron-exact-six' || publicResult.entitlementsSha256 !== entitlements.sha256 ||
        publicResult.signableSetSha256 !== manifest.signableSetSha256 || publicResult.deepStrictVerified !== true ||
        !SHA256.test(publicResult.designatedRequirementSha256 ?? '') ||
        publicResult.decodedEntitlementsSetSha256 !== expectedDecodedEntitlementsSetSha256 ||
        publicResult.microphoneUsageDescriptionSha256 !== sha256Bytes(Buffer.from(info.NSMicrophoneUsageDescription))) {
        throw new ArtifactFactoryError('app signing public result rejected', 1)
      }
    }
  }])
  if (!responses) return { blocked: 'framed FD3 Developer ID Application broker session unavailable' }
  const output = responses[0].outputs[0]
  return {
    inputArtifacts: {
      [invocation.profile.unsignedAppId]: artifactForResult(app),
      appEntitlements: artifactForResult(entitlements), appPackagingManifest: artifactForResult(packaging)
    },
    brokerOutputs: { [output.name]: { path: output.path, sha256: output.sha256, artifactKind: output.artifactKind } }
  }
}

function assembleDmg(invocation, context) {
  if (invocation.value('--signed-app-artifact-kind') !== 'directory-tree-v1') throw new ArtifactFactoryError('signed app artifact kind rejected')
  const app = verifyArtifact(invocation.value('--signed-app'), invocation.value('--signed-app-sha256'), 'directory-tree-v1')
  const pkg = verifyArtifact(invocation.value('--embedded-pkg'), invocation.value('--embedded-pkg-sha256'), 'file')
  const sbom = verifyArtifact(invocation.value('--sbom'), invocation.value('--sbom-sha256'), 'file')
  const root = outputRoot(context)
  const dmgPath = join(root, `unsigned-${invocation.profile.artifactSlug}.dmg`)
  if (existsSync(dmgPath)) throw new ArtifactFactoryError('unsigned DMG output exists')
  if (invocation.fixtureMode) {
    writeCanonicalNoReplace(dmgPath, {
      fixtureArtifact: 'unsigned-dmg', appSha256: app.sha256, pkgSha256: pkg.sha256, sbomSha256: sbom.sha256
    })
  } else {
    const source = join(root, 'dmg-source')
    if (existsSync(source)) throw new ArtifactFactoryError('DMG staging output exists')
    mkdirSync(source)
    cpSync(app.path, join(source, '自動通訳くん.app'), {
      recursive: true,
      dereference: false,
      verbatimSymlinks: true
    })
    copyFileSync(pkg.path, join(source, 'NinjaMic.pkg'), 0)
    copyFileSync(sbom.path, join(source, 'SBOM.json'), 0)
    run('/usr/bin/hdiutil', ['create', '-quiet', '-fs', 'HFS+', '-srcfolder', source, dmgPath])
  }
  const dmg = artifactDescriptor(dmgPath, 'file')
  return {
    inputArtifacts: {
      [invocation.profile.signedAppOutputName]: artifactForResult(app),
      ninjaMicPkg: artifactForResult(pkg), [invocation.profile.sbomId]: artifactForResult(sbom)
    },
    outputArtifacts: { [invocation.profile.unsignedDmgId]: artifactForResult(dmg) },
    embeddedPkgSha256: pkg.sha256, embeddedSbomSha256: sbom.sha256
  }
}

function signDmg(invocation, context) {
  if (invocation.value('--signing-profile-id') !== 'distribution-dmg-v1' ||
    invocation.value('--entitlements-policy') !== 'none') throw new ArtifactFactoryError('DMG signing policy rejected')
  const dmg = verifyArtifact(invocation.value('--unsigned-dmg'), invocation.value('--unsigned-dmg-sha256'), 'file')
  const expectedTeam = invocation.value('--expected-team-id')
  const responses = consumeBroker(context, [{
    operationId: `codesign-${invocation.profile.artifactSlug}-dmg`,
    action: 'codesign-application', audience: `${context.commandId}/step-3`, scopes: ['codesign:application', 'codesign:dmg'],
    inputs: [{ name: invocation.profile.signedDmgInputName, descriptor: dmg }],
    outputNames: [invocation.profile.signedDmgOutputName],
    validatePublicResult: (value, outputs) => {
      exactKeys(value, PUBLIC_RESULT_FIELDS.dmg, 'DMG signing public result')
      if (value.action !== 'codesign-application' || value.resultStatus !== 'signed-and-verified' ||
        value.signingProfileId !== 'distribution-dmg-v1' || value.inputArtifactSha256 !== dmg.sha256 ||
        value.outputArtifactSha256 !== outputs[0].sha256 || value.identityClass !== 'Developer ID Application' ||
        value.teamId !== expectedTeam || value.hardenedRuntime !== false || value.secureTimestamp !== true ||
        value.entitlementsPolicy !== 'none' || value.entitlementsSha256 !== null || value.strictVerified !== true) {
        throw new ArtifactFactoryError('DMG signing public result rejected', 1)
      }
    }
  }])
  if (!responses) return { blocked: 'framed FD3 DMG signing broker session unavailable' }
  const response = responses[0]
  const output = response.outputs[0]
  return {
    inputArtifacts: { [invocation.profile.unsignedDmgId]: artifactForResult(dmg) },
    brokerOutputs: { [output.name]: { path: output.path, sha256: output.sha256, artifactKind: output.artifactKind } },
    identityClass: 'Developer ID Application', teamId: expectedTeam, codesignVerified: true,
    inputUnsignedSha256: dmg.sha256, signedPreStaplePath: output.path, signedPreStapleSha256: output.sha256
  }
}

function notarizeDmg(invocation, context) {
  if (invocation.value('--signed-dmg-artifact-kind') !== 'file') throw new ArtifactFactoryError('signed DMG artifact kind rejected')
  const dmg = verifyArtifact(invocation.value('--signed-dmg'), invocation.value('--signed-dmg-sha256'), 'file')
  const responses = consumeBroker(context, [{
    operationId: `notarize-${invocation.profile.artifactSlug}-dmg`,
    action: 'notary-submit', audience: `${context.commandId}/step-4`, scopes: ['notary:submit'],
    inputs: [{ name: invocation.profile.notaryDmgInputName, descriptor: dmg }],
    outputNames: ['notary-receipt'],
    validatePublicResult: (value, outputs) => {
      exactKeys(value, PUBLIC_RESULT_FIELDS.notary, 'notary public result')
      if (value.action !== 'notary-submit' || value.resultStatus !== 'accepted' ||
        value.submittedArtifactSha256 !== dmg.sha256 || value.notaryStatus !== 'Accepted' ||
        value.notaryReceiptSha256 !== outputs[0].sha256 || !SHA256.test(value.submissionIdSha256 ?? '') ||
        !SHA256.test(value.notaryLogSha256 ?? '') || !RFC3339.test(value.acceptedAt ?? '')) {
        throw new ArtifactFactoryError('notary public result rejected', 1)
      }
      const receipt = JSON.parse(readFileSync(outputs[0].path, 'utf8'))
      exactKeys(receipt, ['artifactType', 'schemaVersion', 'submittedArtifactSha256', 'status', 'submissionIdSha256', 'notaryLogSha256', 'authoritativeQuerySha256', 'acceptedAt'], 'NotaryReceipt')
      if (receipt.artifactType !== 'NotaryReceipt' || receipt.schemaVersion !== '1.0.0' ||
        receipt.submittedArtifactSha256 !== dmg.sha256 || receipt.status !== 'Accepted' ||
        receipt.submissionIdSha256 !== value.submissionIdSha256 || receipt.notaryLogSha256 !== value.notaryLogSha256 ||
        !SHA256.test(receipt.authoritativeQuerySha256 ?? '') || receipt.acceptedAt !== value.acceptedAt) {
        throw new ArtifactFactoryError('NotaryReceipt bytes rejected', 1)
      }
    }
  }])
  if (!responses) return { blocked: 'framed FD3 Apple notary broker session unavailable' }
  const response = responses[0]
  const output = response.outputs[0]
  return {
    inputArtifacts: { [invocation.profile.signedDmgOutputName]: artifactForResult(dmg) },
    brokerOutputs: { 'notary-receipt': { path: output.path, sha256: output.sha256, artifactKind: 'file' } },
    notaryStatus: 'Accepted', submissionIdSha256: response.publicResult.submissionIdSha256,
    notarizedPreStapleSha256: dmg.sha256
  }
}

function commandOutput(command, args, fixtureValue, fixtureMode) {
  if (fixtureMode) return { status: 0, stdout: fixtureValue, stderr: '' }
  const result = spawnSync(command, args, { encoding: 'utf8' })
  return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

function stapleDmg(invocation, context) {
  if (invocation.value('--notary-receipt-artifact-kind') !== 'file') throw new ArtifactFactoryError('notary receipt artifact kind rejected')
  const signed = verifyArtifact(invocation.value('--signed-dmg'), invocation.value('--signed-dmg-sha256'), 'file')
  const notary = verifyArtifact(invocation.value('--notary-receipt'), invocation.value('--notary-receipt-sha256'), 'file')
  const receipt = JSON.parse(readFileSync(notary.path, 'utf8'))
  if (receipt.artifactType !== 'NotaryReceipt' || receipt.schemaVersion !== '1.0.0' ||
    receipt.submittedArtifactSha256 !== signed.sha256 || receipt.status !== 'Accepted' ||
    !SHA256.test(receipt.submissionIdSha256 ?? '') || !SHA256.test(receipt.notaryLogSha256 ?? '') ||
    !SHA256.test(receipt.authoritativeQuerySha256 ?? '') || !RFC3339.test(receipt.acceptedAt ?? '')) {
    throw new ArtifactFactoryError('NotaryReceipt correlation rejected')
  }
  const root = outputRoot(context)
  const stapledPath = join(root, `${invocation.profile.artifactSlug}-stapled.dmg`)
  if (existsSync(stapledPath)) throw new ArtifactFactoryError('stapled DMG output exists')
  copyFileSync(signed.path, stapledPath, 0)
  if (invocation.fixtureMode) writeFileSync(stapledPath, Buffer.concat([readFileSync(stapledPath), Buffer.from('\nfixture-staple\n')]))
  const staple = commandOutput('/usr/bin/xcrun', ['stapler', 'staple', stapledPath], 'fixture staple', invocation.fixtureMode)
  const validate = commandOutput('/usr/bin/xcrun', ['stapler', 'validate', stapledPath], 'fixture validate', invocation.fixtureMode)
  const signature = commandOutput('/usr/bin/codesign', ['--verify', '--strict', '--verbose=4', stapledPath], 'fixture codesign', invocation.fixtureMode)
  if (staple.status !== 0 || validate.status !== 0 || signature.status !== 0) throw new ArtifactFactoryError('staple/validate/codesign verification failed', 1)
  const stapled = artifactDescriptor(stapledPath, 'file')
  const verificationPath = join(dirname(resultPath()), 'staple-verification-receipt.json')
  const combined = (result) => Buffer.from(`${result.stdout}${result.stderr}`)
  writeCanonicalNoReplace(verificationPath, {
    artifactType: 'StapleVerificationReceipt', schemaVersion: '1.0.0', artifactTypeUnderTest: 'dmg',
    preStapleSha256: signed.sha256, postStapleSha256: stapled.sha256,
    notaryReceipt: { path: notary.path, sha256: notary.sha256 },
    notarySubmissionIdSha256: receipt.submissionIdSha256,
    stapler: {
      tool: 'xcrun-stapler', stapleExitCode: staple.status, validateExitCode: validate.status,
      stdoutSha256: sha256Bytes(Buffer.concat([combined(staple), combined(validate)])),
      stderrSha256: sha256Bytes(Buffer.from(`${staple.stderr}${validate.stderr}`))
    },
    signatureVerification: { tool: 'codesign', strictVerified: true, outputSha256: sha256Bytes(combined(signature)) },
    verifiedAt: now()
  })
  const verification = artifactDescriptor(verificationPath, 'file')
  return {
    inputArtifacts: {
      [invocation.profile.signedDmgOutputName]: artifactForResult(signed), notaryReceipt: artifactForResult(notary)
    },
    outputArtifacts: { [invocation.profile.terminalDmgId]: artifactForResult(stapled) },
    notarizedPreStapleSha256: signed.sha256, stapleValidated: true, codesignVerified: true,
    stapledPath: stapled.path, stapledSha256: stapled.sha256,
    notaryReceiptPath: notary.path, notaryReceiptSha256: notary.sha256,
    stapleVerificationReceipt: verification
  }
}

export function parseImmutableStoreUri(value) {
  let url
  try { url = new URL(value) } catch { throw new ArtifactFactoryError('immutable store URI rejected') }
  if (url.toString() !== value || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.port ||
    url.pathname === '/' || !url.pathname.endsWith('/')) {
    throw new ArtifactFactoryError('immutable store URI must be canonical non-root HTTPS base with trailing slash')
  }
  return url.toString()
}

function publish(invocation, context) {
  const stapled = verifyArtifact(invocation.value('--stapled-dmg'), invocation.value('--stapled-dmg-sha256'), 'file')
  const signed = verifyArtifact(invocation.value('--signed-pre-staple-dmg'), invocation.value('--signed-pre-staple-dmg-sha256'), 'file')
  const sbom = verifyArtifact(invocation.value('--sbom'), invocation.value('--sbom-sha256'), 'file')
  const stapleDescriptor = verifyArtifact(invocation.value('--staple-verification-receipt'), invocation.value('--staple-verification-receipt-sha256'), 'file')
  const staple = JSON.parse(readFileSync(stapleDescriptor.path, 'utf8'))
  if (staple.artifactType !== 'StapleVerificationReceipt' || staple.schemaVersion !== '1.0.0' ||
    staple.artifactTypeUnderTest !== 'dmg' || staple.preStapleSha256 !== signed.sha256 ||
    staple.postStapleSha256 !== stapled.sha256 || staple.stapler?.stapleExitCode !== 0 ||
    staple.stapler?.validateExitCode !== 0 || staple.signatureVerification?.strictVerified !== true) {
    throw new ArtifactFactoryError('StapleVerificationReceipt rejected')
  }
  const notary = verifyArtifact(staple.notaryReceipt?.path, staple.notaryReceipt?.sha256, 'file')
  const notaryValue = JSON.parse(readFileSync(notary.path, 'utf8'))
  if (notaryValue.submittedArtifactSha256 !== signed.sha256 || notaryValue.status !== 'Accepted' ||
    notaryValue.submissionIdSha256 !== staple.notarySubmissionIdSha256) throw new ArtifactFactoryError('terminal notary lineage rejected')
  const storeUri = parseImmutableStoreUri(invocation.value('--immutable-store-uri'))
  const operations = [
    {
      artifactId: invocation.profile.terminalDmgId, descriptor: stapled,
      inputName: invocation.profile.terminalDmgId,
      operationId: `publish-${invocation.profile.artifactSlug}-dmg`,
      outputName: invocation.profile.publishDmgReceiptName,
      objectKey: `v0.3/${context.releaseProfile}/${invocation.profile.terminalDmgId}/${stapled.sha256}`
    },
    {
      artifactId: invocation.profile.terminalSbomId, descriptor: sbom,
      inputName: 'sbom',
      operationId: `publish-${invocation.profile.artifactSlug}-sbom`,
      outputName: 'sbom-store-receipt',
      objectKey: `v0.3/${context.releaseProfile}/${invocation.profile.terminalSbomId}/${sbom.sha256}`
    }
  ]
  const responses = consumeBroker(context, operations.map((operation) => ({
    operationId: operation.operationId, action: 'artifact-store-create',
    audience: `${context.commandId}/step-6`, scopes: ['artifact-store:create-no-replace'],
    inputs: [{ name: operation.inputName, descriptor: operation.descriptor }], outputNames: [operation.outputName],
    validatePublicResult: (value, outputs) => {
      exactKeys(value, PUBLIC_RESULT_FIELDS.store, 'immutable store public result')
      if (value.action !== 'artifact-store-create' || value.resultStatus !== 'created-or-identical' ||
        value.objectKey !== operation.objectKey ||
        value.expectedSha256 !== operation.descriptor.sha256 || value.expectedByteLength !== statSync(operation.descriptor.path).size ||
        value.storeReceiptSha256 !== outputs[0].sha256 || value.conditionalCreate !== true ||
        value.overwriteAttemptCount !== 0 || !SHA256.test(value.providerEtagSha256 ?? '') ||
        value.createOutcome === 'created' && value.existingObjectByteEqual !== false ||
        value.createOutcome === 'already-exists-identical' && value.existingObjectByteEqual !== true ||
        !['created', 'already-exists-identical'].includes(value.createOutcome)) {
        throw new ArtifactFactoryError('immutable store public result rejected', 1)
      }
    }
  })))
  if (!responses) return { blocked: 'framed FD3 immutable artifact-store publisher session unavailable' }
  const outputArtifacts = {
    [invocation.profile.terminalDmgId]: artifactForResult(stapled),
    [invocation.profile.terminalSbomId]: artifactForResult(sbom)
  }
  const brokerOutputs = Object.fromEntries(responses.map((response) => {
    const output = response.outputs[0]
    return [output.name, { path: output.path, sha256: output.sha256, artifactKind: output.artifactKind }]
  }))
  const publishResults = operations.map((operation, index) => ({
    artifactId: operation.artifactId,
    providerCreateOutcome: responses[index].publicResult.createOutcome === 'created' ? 'CREATED' : 'ALREADY_EXISTS',
    objectKey: operation.objectKey,
    expectedContentSha256: operation.descriptor.sha256,
    expectedContentLength: statSync(operation.descriptor.path).size,
    overwriteAttemptCount: 0
  }))
  const team = invocation.fixtureMode
    ? 'FIXTURETEAM'
    : (() => {
        const details = run('/usr/bin/codesign', ['-dv', '--verbose=4', stapled.path])
        return /^TeamIdentifier=(.+)$/mu.exec(`${details.stdout}${details.stderr}`)?.[1]?.trim()
      })()
  if (!team) throw new ArtifactFactoryError('signed DMG Team ID unavailable')
  return {
    inputArtifacts: {
      [invocation.profile.terminalDmgId]: artifactForResult(stapled),
      [invocation.profile.terminalSbomId]: artifactForResult(sbom),
      stapleVerificationReceipt: artifactForResult(stapleDescriptor)
    },
    outputArtifacts, brokerOutputs,
    identityClass: 'Developer ID Application', teamId: team, codesignVerified: true,
    inputUnsignedSha256: signed.sha256, signedPreStaplePath: signed.path, signedPreStapleSha256: signed.sha256,
    notarizedPreStapleSha256: signed.sha256, stapledPath: stapled.path, stapledSha256: stapled.sha256,
    notaryReceiptPath: notary.path, notaryReceiptSha256: notary.sha256,
    stapleReceiptPath: stapleDescriptor.path, stapleReceiptSha256: stapleDescriptor.sha256,
    immutableStoreUriHash: sha256Bytes(Buffer.from(storeUri)), storePrefix: `v0.3/${context.releaseProfile}/`,
    publishResults
  }
}

export function executeStage(invocation, context) {
  switch (invocation.stage) {
    case 'build': return buildUnsignedApp(invocation, context)
    case 'sign-app': return signApp(invocation, context)
    case 'assemble-dmg': return assembleDmg(invocation, context)
    case 'sign-dmg': return signDmg(invocation, context)
    case 'notarize-dmg': return notarizeDmg(invocation, context)
    case 'staple-verify-dmg': return stapleDmg(invocation, context)
    case 'publish': return publish(invocation, context)
    default: throw new ArtifactFactoryError('unknown artifact stage')
  }
}

export function writeBlockedResult(context, stage, reason) {
  writeCanonicalNoReplace(resultPath(), artifactStepResult(context, {
    blocked: { stageId: stage, reason, externalEffects: 0 }
  }))
}

export function writeSuccessResult(context, metrics) {
  writeCanonicalNoReplace(resultPath(), artifactStepResult(context, metrics))
}
