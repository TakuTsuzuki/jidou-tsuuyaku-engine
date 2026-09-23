import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import {
  chmodSync,
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  readdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { createConnection, createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { createCommercialRuntimeConfigResource } from '../src/main/commercial/config'

const root = resolve(__dirname, '..')
const cli = join(root, 'scripts/artifact-factory.mjs')
const sha256 = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex')

function fixedRootAuthority(componentRoot: string): string {
  const commonGitDirectory = spawnSync('git', [
    '-C', componentRoot, 'rev-parse', '--path-format=absolute', '--git-common-dir'
  ], { encoding: 'utf8' })
  if (commonGitDirectory.status !== 0) throw new Error('component git common directory is unavailable')
  const canonicalComponentRoot = resolve(commonGitDirectory.stdout.trim(), '..')
  // The product root (master) is the authority since the 2026-09-05 lineage cleanup;
  // the dboot-candidate worktree that used to hold the candidate no longer exists.
  return resolve(canonicalComponentRoot, '..')
}

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right))
      .map(([key, child]) => [key, sorted(child)]))
  }
  return value
}

const canonical = (value: unknown): string => JSON.stringify(sorted(value))

function writeCanonical(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${canonical(value)}\n`)
}

function normalizeFixtureTree(path: string): void {
  const info = lstatSync(path)
  if (info.isSymbolicLink()) return
  if (info.isDirectory()) {
    for (const name of readdirSync(path)) normalizeFixtureTree(join(path, name))
    chmodSync(path, 0o755)
  } else {
    chmodSync(path, info.mode & 0o111 ? 0o755 : 0o644)
  }
  utimesSync(path, 0, 0)
}

interface Profile {
  key: 'personal' | 'commercial-sandbox' | 'commercial-live' | 'commercial-100'
  commandId: string
  releaseProfile: 'personal-invite' | 'initial' | 'commercial-live-initial' | 'commercial-100'
  domain: 'personal' | 'commercialSandbox' | 'commercialLive' | 'commercial100'
  unsignedAppId: string
  signedAppName: string
  sbomBuildId: string
  unsignedDmgId: string
  signedDmgName: string
  notaryDmgInputName: string
  terminalDmgId: string
  terminalSbomId: string
  dmgReceiptName: string
}

const profiles: Profile[] = [
  {
    key: 'personal', commandId: 'E-artifact-factory-personal', releaseProfile: 'personal-invite',
    domain: 'personal', unsignedAppId: 'unsignedPersonalApp', signedAppName: 'signed-personal-app',
    sbomBuildId: 'personalSbom', unsignedDmgId: 'unsignedPersonalDmg', signedDmgName: 'signed-personal-dmg',
    notaryDmgInputName: 'signedPersonalDmg',
    terminalDmgId: 'personalDmg', terminalSbomId: 'sbom', dmgReceiptName: 'personal-dmg-store-receipt'
  },
  {
    key: 'commercial-sandbox', commandId: 'E-artifact-factory-commercial-sandbox', releaseProfile: 'initial',
    domain: 'commercialSandbox', unsignedAppId: 'unsignedCommercialSandboxApp',
    signedAppName: 'signed-commercial-sandbox-app', sbomBuildId: 'commercialSandboxSbom',
    unsignedDmgId: 'unsignedCommercialSandboxDmg', signedDmgName: 'signed-commercial-sandbox-dmg',
    notaryDmgInputName: 'signedCommercialSandboxDmg',
    terminalDmgId: 'commercialSandboxDmg', terminalSbomId: 'commercialSandboxSbom',
    dmgReceiptName: 'commercial-sandbox-dmg-store-receipt'
  },
  {
    key: 'commercial-live', commandId: 'E-artifact-factory-commercial-live', releaseProfile: 'commercial-live-initial',
    domain: 'commercialLive', unsignedAppId: 'unsignedCommercialLiveApp',
    signedAppName: 'signed-commercial-live-app', sbomBuildId: 'commercialLiveSbom',
    unsignedDmgId: 'unsignedCommercialLiveDmg', signedDmgName: 'signed-commercial-live-dmg',
    notaryDmgInputName: 'signedCommercialLiveDmg',
    terminalDmgId: 'commercialLiveDmg', terminalSbomId: 'commercialLiveSbom',
    dmgReceiptName: 'commercial-live-dmg-store-receipt'
  },
  {
    key: 'commercial-100', commandId: 'E-artifact-factory-commercial-100', releaseProfile: 'commercial-100',
    domain: 'commercial100', unsignedAppId: 'unsignedCommercial100App',
    signedAppName: 'signed-commercial-100-app', sbomBuildId: 'commercial100Sbom',
    unsignedDmgId: 'unsignedCommercial100Dmg', signedDmgName: 'signed-commercial-100-dmg',
    notaryDmgInputName: 'signedCommercial100Dmg',
    terminalDmgId: 'commercial100Dmg', terminalSbomId: 'commercial100Sbom',
    dmgReceiptName: 'commercial-100-dmg-store-receipt'
  }
]

interface Fixture {
  dir: string
  app: string
  workspace: string
  toolchain: string
  pkg: string
}

function makeFixture(commercial100 = false): Fixture {
  const dir = mkdtempSync(join(tmpdir(), 'jido-artifact-factory-'))
  const workspace = join(dir, 'WorkspaceManifest.json')
  const toolchain = join(dir, 'ToolchainManifest.json')
  writeCanonical(workspace, {
    workspaces: {
      drivers: { commitSha: '1'.repeat(40) }, engine: { commitSha: '2'.repeat(40) },
      root: { commitSha: '3'.repeat(40) }, server: { commitSha: '4'.repeat(40) }
    }
  })
  writeCanonical(toolchain, { node: process.version, fixture: true })
  const app = join(dir, 'Fixture.app')
  const executableName = commercial100 ? '自動通訳くん' : 'Fixture'
  mkdirSync(join(app, 'Contents/MacOS'), { recursive: true })
  writeFileSync(join(app, 'Contents/Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>${executableName}</string>
<key>CFBundleIdentifier</key><string>com.takutsuzuki.jido-tsuyaku-kun</string>
<key>NSMicrophoneUsageDescription</key><string>通訳のためにマイクを使用します。</string>
${commercial100 ? `<key>CFBundleURLTypes</key><array><dict>
<key>CFBundleURLName</key><string>自動通訳くん Commercial OAuth callback</string>
<key>CFBundleURLSchemes</key><array><string>jidotsuyaku</string></array>
</dict></array>` : ''}
</dict></plist>`)
  writeFileSync(join(app, 'Contents/MacOS', executableName), Buffer.from('cffaedfe00000000', 'hex'))
  chmodSync(join(app, 'Contents/MacOS', executableName), 0o755)
  if (commercial100) {
    const key = 'sb_publishable_artifact_factory_fixture'
    const authorityDirectory = join(dir, 'authority')
    mkdirSync(authorityDirectory)
    const rootAuthorityPath = join(authorityDirectory, 'root.json')
    const serverAuthorityPath = join(authorityDirectory, 'server.json')
    const common = {
      releaseTargetId: 'commercial-live-initial', endpointClass: 'live',
      apiOrigin: 'https://api.example.invalid', supabaseOrigin: 'https://project.supabase.invalid',
      credentialIssuerId: 'issuer-fixture', stripeAccountRef: 'account-fixture',
      providerCredentialRef: 'provider-ref', operatorCredentialRef: 'operator-ref',
      stripeCredentialRef: 'stripe-ref'
    }
    writeFileSync(rootAuthorityPath, JSON.stringify({
      status: 'configured',
      commercialLive: {
        ...common, dependencyProfileSemanticLabel: 'commercial-sandbox-initial', stripeMode: 'live'
      }
    }))
    writeFileSync(serverAuthorityPath, JSON.stringify({
      schemaVersion: '1.0.0', ...common, supabaseAnonKeySha256: sha256(key)
    }))
    const resource = createCommercialRuntimeConfigResource({
      JIDO_COMMERCIAL_ROOT_AUTHORITY_PATH: rootAuthorityPath,
      JIDO_COMMERCIAL_ROOT_AUTHORITY_SHA256: sha256(readFileSync(rootAuthorityPath)),
      JIDO_COMMERCIAL_SERVER_AUTHORITY_PATH: serverAuthorityPath,
      JIDO_COMMERCIAL_SERVER_AUTHORITY_SHA256: sha256(readFileSync(serverAuthorityPath)),
      JIDO_COMMERCIAL_SUPABASE_ANON_KEY: key
    })
    if (!resource) throw new Error('cannot construct Commercial100 artifact fixture')
    mkdirSync(join(app, 'Contents/Resources'))
    writeFileSync(join(app, 'Contents/Resources/commercial-runtime-config.v1.json'), resource)
  }
  normalizeFixtureTree(app)
  const pkg = join(dir, 'NinjaMic.pkg')
  writeFileSync(pkg, 'fixture-ninjamic-pkg')
  return { dir, app, workspace, toolchain, pkg }
}

function contextArgs(profile: Profile, stepIndex: number, fixture: Fixture): string[] {
  return [
    '--artifact-command-id', profile.commandId,
    '--artifact-step-index', String(stepIndex),
    '--artifact-release-profile', profile.releaseProfile,
    '--artifact-domain', profile.domain,
    '--workspace-manifest', fixture.workspace,
    '--toolchain-manifest', fixture.toolchain
  ]
}

function runSyncStage(profile: Profile, fixture: Fixture, stage: string, step: number, args: string[], result: string, extraEnv: NodeJS.ProcessEnv = {}, fixtureEffectZero = true) {
  return spawnSync(process.execPath, [cli, ...(fixtureEffectZero ? ['--fixture-effect-zero'] : []), '--factory-profile', profile.key, stage, ...contextArgs(profile, step, fixture), ...args], {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      JIDO_ARTIFACT_FIXTURE_APP: fixture.app,
      NINJAMIC_RESULT_PATH: result,
      ...extraEnv
    }
  })
}

function readResult(path: string): any {
  return JSON.parse(readFileSync(path, 'utf8'))
}

function frame(value: unknown): Buffer {
  const body = Buffer.from(canonical(value))
  const prefix = Buffer.alloc(4)
  prefix.writeUInt32BE(body.length)
  return Buffer.concat([prefix, body])
}

function writeFrame(socket: Socket, value: unknown): void {
  socket.write(frame(value))
}

type Responder = (request: any) => any

async function runBrokerStage(
  profile: Profile,
  fixture: Fixture,
  stage: string,
  step: number,
  args: string[],
  result: string,
  responders: Responder[]
): Promise<{ status: number | null; stdout: string; stderr: string; requestCount: number }> {
  const socketPath = join('/tmp', `jaf-${process.pid}-${step}-${randomUUID().slice(0, 8)}.sock`)
  let requestCount = 0
  let handlerError: unknown
  let peerFinishedResolve!: () => void
  const peerFinished = new Promise<void>((resolvePeer) => { peerFinishedResolve = resolvePeer })
  const server = createServer((socket) => {
    const legacySubject = {
      phase: 'pre-candidate', releaseProfile: profile.releaseProfile,
      baselineApprovalSha256: '1'.repeat(64), designBundleSha256: '2'.repeat(64),
      releaseEnvironmentSha256: '3'.repeat(64), sourceSnapshotSha256: '4'.repeat(64),
      credentialBrokerReceiptKeyRefSha256: '5'.repeat(64),
      workspaceManifestSha256: sha256(readFileSync(fixture.workspace)),
      toolchainSha256: sha256(readFileSync(fixture.toolchain)),
      materializationAttempt: { attemptId: 'fixture-attempt', path: '/fixture/attempt', sha256: '8'.repeat(64) }
    }
    writeFrame(socket, {
      schemaVersion: '1.0.0', sessionId: 'a'.repeat(64),
      subject: ['commercial-live', 'commercial-100'].includes(profile.key) ? {
        phase: 'pre-candidate', subjectType: 'InitialPaidReleaseCeremonySubject/v1',
        commandId: profile.commandId, releaseProfile: profile.releaseProfile,
        releaseEnvironmentSha256: '3'.repeat(64), credentialBrokerReceiptKeyRefSha256: '5'.repeat(64),
        ceremonyPlanSha256: '1'.repeat(64), sourceAuthoritySha256: '2'.repeat(64),
        shipGateSha256: '4'.repeat(64), shipReceiptSha256: '6'.repeat(64),
        workspaceManifestSha256: legacySubject.workspaceManifestSha256,
        toolchainSha256: legacySubject.toolchainSha256,
        materializationAttempt: legacySubject.materializationAttempt, notarySubmitPolicy: 'reconcile-or-submit'
      } : legacySubject,
      runId: 'fixture-run', commandId: profile.commandId, stepIndex: step,
      brokerExecutableSha256: 'b'.repeat(64), executionManifestSha256: 'c'.repeat(64)
    })
    let buffered = Buffer.alloc(0)
    socket.on('data', (chunk) => {
      try {
        buffered = Buffer.concat([buffered, chunk])
        while (buffered.length >= 4) {
          const length = buffered.readUInt32BE(0)
          if (buffered.length < length + 4) break
          const request = JSON.parse(buffered.subarray(4, length + 4).toString('utf8'))
          buffered = buffered.subarray(length + 4)
          const responder = responders[requestCount]
          if (!responder) throw new Error('unexpected broker request')
          requestCount++
          writeFrame(socket, responder(request))
          if (requestCount === responders.length) socket.end()
        }
      } catch (error) {
        handlerError = error
        socket.destroy()
      }
    })
    socket.on('close', peerFinishedResolve)
  })
  server.listen(socketPath)
  await once(server, 'listening')
  const client = createConnection(socketPath)
  await once(client, 'connect')
  const child = spawn(process.execPath, [cli, '--fixture-effect-zero', '--factory-profile', profile.key, stage, ...contextArgs(profile, step, fixture), ...args], {
    cwd: root,
    env: {
      ...process.env,
      JIDO_ARTIFACT_FIXTURE_APP: fixture.app,
      NINJAMIC_RESULT_PATH: result,
      NINJAMIC_BROKER_FD: '3'
    },
    stdio: ['ignore', 'pipe', 'pipe', client]
  })
  client.destroy()
  let stdout = ''
  let stderr = ''
  child.stdout?.setEncoding('utf8').on('data', (chunk) => { stdout += chunk })
  child.stderr?.setEncoding('utf8').on('data', (chunk) => { stderr += chunk })
  const [status] = await once(child, 'exit') as [number | null]
  await peerFinished
  await new Promise<void>((resolveClose) => server.close(() => resolveClose()))
  rmSync(socketPath, { force: true })
  if (handlerError) throw handlerError
  return { status, stdout, stderr, requestCount }
}

async function descriptor(path: string, artifactKind: 'file' | 'directory-tree-v1') {
  const library = await import('../scripts/artifact-factory-lib.mjs')
  return library.artifactDescriptor(path, artifactKind)
}

async function brokerOutput(path: string, artifactKind: 'file' | 'directory-tree-v1') {
  const library = await import('../scripts/artifact-factory-lib.mjs')
  const artifact = library.artifactDescriptor(path, artifactKind)
  const byteLength = artifactKind === 'file'
    ? readFileSync(path).length
    : Buffer.byteLength(library.canonicalString(library.directoryTreeManifest(path)))
  return { ...artifact, byteLength }
}

function brokerResponse(request: any, publicResult: any, output: any, receipt: any): any {
  return {
    schemaVersion: '1.0.0', sessionId: 'a'.repeat(64),
    runId: request.runId, stepIndex: request.stepIndex,
    operationSequenceU64: request.operationSequenceU64,
    operationId: request.operationId, action: request.action, outcome: 'completed',
    publicResult, outputs: [output],
    receipt: { path: receipt.path, sha256: receipt.sha256 }
  }
}

async function exerciseSevenStages(profile: Profile): Promise<any> {
  const fixture = makeFixture(profile.key === 'commercial-100')
  try {
    const result = (step: number) => join(fixture.dir, `step-${step}.json`)
    const buildArgs = [
      '--release-profile', profile.releaseProfile, '--domain', profile.domain,
      '--app-entitlements', join(root, 'build/entitlements.mac.plist'),
      '--embedded-pkg', fixture.pkg, '--embedded-pkg-sha256', sha256(readFileSync(fixture.pkg)),
      '--emit-signing-input-descriptor', 'appEntitlements',
      '--emit-app-packaging-manifest', 'appPackagingManifest', '--json'
    ]
    const built = runSyncStage(profile, fixture, 'build', 0, buildArgs, result(0))
    expect(built.status, built.stderr).toBe(0)
    const rawStep0 = readFileSync(result(0), 'utf8')
    expect(rawStep0).toBe(canonical(JSON.parse(rawStep0)))
    const step0 = readResult(result(0))
    expect(Object.keys(step0)).toEqual([
      'commandId', 'components', 'domain', 'finishedAt', 'metrics', 'releaseProfile',
      'schemaRef', 'schemaVersion', 'startedAt', 'stepIndex', 'toolchainSha256'
    ].sort())
    expect(step0.metrics.outputArtifacts[profile.unsignedAppId].path).toBeTruthy()
    const unsignedApp = step0.metrics.outputArtifacts[profile.unsignedAppId]
    const entitlements = step0.metrics.signingInputs.appEntitlements
    const packaging = step0.metrics.signingInputs.appPackagingManifest
    const signedAppPath = join(fixture.dir, 'broker', profile.signedAppName)
    cpSync(unsignedApp.path, signedAppPath, { recursive: true, preserveTimestamps: true })
    mkdirSync(join(signedAppPath, 'Contents/_CodeSignature'), { recursive: true })
    writeFileSync(join(signedAppPath, 'Contents/_CodeSignature/CodeResources'), 'fixture-signature')
    normalizeFixtureTree(signedAppPath)
    const signedApp = await brokerOutput(signedAppPath, 'directory-tree-v1')
    const appReceiptPath = join(fixture.dir, 'broker/app-sign-receipt.json')
    writeCanonical(appReceiptPath, { fixture: 'app-sign-receipt' })
    const appReceipt = await descriptor(appReceiptPath, 'file')
    const packagingValue = readResult(packaging.path)
    const entitlementValue = JSON.parse(spawnSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', entitlements.path], { encoding: 'utf8' }).stdout)
    const decodedSetHash = sha256(canonical(packagingValue.entries.map((entry: any) => ({
      path: entry.path, entitlements: entry.entitlementMode === 'exact-profile' ? entitlementValue : {}
    }))))
    const signAppArgs = [
      '--unsigned-app', unsignedApp.path, '--unsigned-app-sha256', unsignedApp.sha256,
      '--expected-team-id', 'FIXTURETEAM', '--signing-profile-id', 'electron-app-distribution-v1',
      '--entitlements', entitlements.path, '--entitlements-sha256', entitlements.sha256,
      '--packaging-manifest', packaging.path, '--packaging-manifest-sha256', packaging.sha256,
      '--require-signable-set-exact', '--require-entitlements-exact', '--require-hardened-runtime',
      '--require-secure-timestamp', '--require-microphone-usage-description', '--verify-deep-strict', '--json'
    ]
    const signedAppRun = await runBrokerStage(profile, fixture, 'sign-app', 1, signAppArgs, result(1), [
      (request) => {
        expect(request.inputDescriptors.map((entry: any) => entry.name))
          .toEqual([profile.unsignedAppId, 'appEntitlements', 'appPackagingManifest'])
        expect(request.inputDescriptors[0].byteLength).toBeGreaterThan(0)
        return brokerResponse(request, {
          action: 'codesign-application', resultStatus: 'signed-and-verified',
          signingProfileId: 'electron-app-distribution-v1', inputArtifactSha256: unsignedApp.sha256,
          outputArtifactSha256: signedApp.sha256, identityClass: 'Developer ID Application',
          teamId: 'FIXTURETEAM', bundleId: 'com.takutsuzuki.jido-tsuyaku-kun',
          designatedRequirementSha256: 'd'.repeat(64), signableSetSha256: packagingValue.signableSetSha256,
          hardenedRuntime: true, secureTimestamp: true, entitlementsPolicy: 'electron-exact-six',
          entitlementsSha256: entitlements.sha256, decodedEntitlementsSetSha256: decodedSetHash,
          microphoneUsageDescriptionSha256: sha256('通訳のためにマイクを使用します。'), deepStrictVerified: true
        }, { name: profile.signedAppName, ...signedApp }, appReceipt)
      }
    ])
    expect(signedAppRun.status, signedAppRun.stderr).toBe(0)
    expect(signedAppRun.requestCount).toBe(1)
    const step1 = readResult(result(1))

    const pkg = await descriptor(fixture.pkg, 'file')
    const sbom = step0.metrics.outputArtifacts[profile.sbomBuildId]
    const assembled = runSyncStage(profile, fixture, 'assemble-dmg', 2, [
      '--signed-app', step1.metrics.brokerOutputs[profile.signedAppName].path,
      '--signed-app-sha256', step1.metrics.brokerOutputs[profile.signedAppName].sha256,
      '--signed-app-artifact-kind', 'directory-tree-v1',
      '--embedded-pkg', pkg.path, '--embedded-pkg-sha256', pkg.sha256,
      '--sbom', sbom.path, '--sbom-sha256', sbom.sha256, '--json'
    ], result(2))
    expect(assembled.status, assembled.stderr).toBe(0)
    const step2 = readResult(result(2))
    const unsignedDmg = step2.metrics.outputArtifacts[profile.unsignedDmgId]

    const signedDmgPath = join(fixture.dir, 'broker', profile.signedDmgName)
    writeFileSync(signedDmgPath, Buffer.concat([readFileSync(unsignedDmg.path), Buffer.from('\nfixture-signature\n')]))
    const signedDmg = await brokerOutput(signedDmgPath, 'file')
    const dmgSignReceiptPath = join(fixture.dir, 'broker/dmg-sign-receipt.json')
    writeCanonical(dmgSignReceiptPath, { fixture: 'dmg-sign-receipt' })
    const dmgSignReceipt = await descriptor(dmgSignReceiptPath, 'file')
    const signedDmgRun = await runBrokerStage(profile, fixture, 'sign-dmg', 3, [
      '--unsigned-dmg', unsignedDmg.path, '--unsigned-dmg-sha256', unsignedDmg.sha256,
      '--expected-team-id', 'FIXTURETEAM', '--signing-profile-id', 'distribution-dmg-v1',
      '--entitlements-policy', 'none', '--require-secure-timestamp', '--json'
    ], result(3), [(request) => brokerResponse(request, {
      action: 'codesign-application', resultStatus: 'signed-and-verified', signingProfileId: 'distribution-dmg-v1',
      inputArtifactSha256: unsignedDmg.sha256, outputArtifactSha256: signedDmg.sha256,
      identityClass: 'Developer ID Application', teamId: 'FIXTURETEAM', hardenedRuntime: false,
      secureTimestamp: true, entitlementsPolicy: 'none', entitlementsSha256: null, strictVerified: true
    }, { name: profile.signedDmgName, ...signedDmg }, dmgSignReceipt)])
    expect(signedDmgRun.status, signedDmgRun.stderr).toBe(0)
    const step3 = readResult(result(3))

    const notaryPath = join(fixture.dir, 'broker/notary-receipt.json')
    const notaryValue = {
      artifactType: 'NotaryReceipt', schemaVersion: '1.0.0', submittedArtifactSha256: signedDmg.sha256,
      status: 'Accepted', submissionIdSha256: 'e'.repeat(64), notaryLogSha256: 'f'.repeat(64),
      authoritativeQuerySha256: '1'.repeat(64), acceptedAt: '2026-08-29T00:00:00.000Z'
    }
    writeCanonical(notaryPath, notaryValue)
    const notary = await brokerOutput(notaryPath, 'file')
    const notaryOperationReceiptPath = join(fixture.dir, 'broker/notary-operation-receipt.json')
    writeCanonical(notaryOperationReceiptPath, { fixture: 'notary-operation-receipt' })
    const notaryOperationReceipt = await descriptor(notaryOperationReceiptPath, 'file')
    const notarized = await runBrokerStage(profile, fixture, 'notarize-dmg', 4, [
      '--signed-dmg', signedDmg.path, '--signed-dmg-sha256', signedDmg.sha256,
      '--signed-dmg-artifact-kind', 'file', '--json'
    ], result(4), [(request) => {
      expect(request.inputDescriptors.map((entry: any) => entry.name)).toEqual([profile.notaryDmgInputName])
      return brokerResponse(request, {
        action: 'notary-submit', resultStatus: 'accepted', submittedArtifactSha256: signedDmg.sha256,
        submissionIdSha256: notaryValue.submissionIdSha256, notaryStatus: 'Accepted',
        notaryLogSha256: notaryValue.notaryLogSha256, notaryReceiptSha256: notary.sha256,
        acceptedAt: notaryValue.acceptedAt
      }, { name: 'notary-receipt', ...notary }, notaryOperationReceipt)
    }])
    expect(notarized.status, notarized.stderr).toBe(0)

    const stapled = runSyncStage(profile, fixture, 'staple-verify-dmg', 5, [
      '--signed-dmg', step3.metrics.brokerOutputs[profile.signedDmgName].path,
      '--signed-dmg-sha256', step3.metrics.brokerOutputs[profile.signedDmgName].sha256,
      '--notary-receipt', notary.path, '--notary-receipt-sha256', notary.sha256,
      '--notary-receipt-artifact-kind', 'file', '--emit-staple-verification-receipt', '--json'
    ], result(5))
    expect(stapled.status, stapled.stderr).toBe(0)
    const step5 = readResult(result(5))
    const terminal = step5.metrics.outputArtifacts[profile.terminalDmgId]
    const stapleReceipt = step5.metrics.stapleVerificationReceipt

    const publishInputs = [
      { artifactId: profile.terminalDmgId, descriptor: terminal, outputName: profile.dmgReceiptName },
      { artifactId: profile.terminalSbomId, descriptor: sbom, outputName: 'sbom-store-receipt' }
    ]
    const publishResponders: Responder[] = []
    for (const [index, publication] of publishInputs.entries()) {
      const receiptPath = join(fixture.dir, `broker/store-receipt-${index}.json`)
      writeCanonical(receiptPath, { fixture: 'store-receipt', artifactId: publication.artifactId })
      const output = await brokerOutput(receiptPath, 'file')
      const operationReceiptPath = join(fixture.dir, `broker/store-operation-receipt-${index}.json`)
      writeCanonical(operationReceiptPath, { fixture: 'store-operation-receipt', artifactId: publication.artifactId })
      const operationReceipt = await descriptor(operationReceiptPath, 'file')
      publishResponders.push((request) => {
        expect(request.inputDescriptors.map((entry: any) => entry.name)).toEqual([index === 0 ? profile.terminalDmgId : 'sbom'])
        return brokerResponse(request, {
          action: 'artifact-store-create', resultStatus: 'created-or-identical',
          objectKey: `v0.3/${profile.releaseProfile}/${publication.artifactId}/${publication.descriptor.sha256}`,
          createOutcome: index === 0 ? 'created' : 'already-exists-identical',
          expectedSha256: publication.descriptor.sha256,
          expectedByteLength: readFileSync(publication.descriptor.path).length,
          providerEtagSha256: '9'.repeat(64), storeReceiptSha256: output.sha256,
          conditionalCreate: true, overwriteAttemptCount: 0, existingObjectByteEqual: index !== 0
        }, { name: publication.outputName, ...output }, operationReceipt)
      })
    }
    const published = await runBrokerStage(profile, fixture, 'publish', 6, [
      '--stapled-dmg', terminal.path, '--stapled-dmg-sha256', terminal.sha256,
      '--signed-pre-staple-dmg', signedDmg.path, '--signed-pre-staple-dmg-sha256', signedDmg.sha256,
      '--sbom', sbom.path, '--sbom-sha256', sbom.sha256,
      '--artifact-id', profile.terminalDmgId, '--additional-artifact-id', 'sbom',
      '--immutable-store-uri', 'https://artifacts.invalid/release-base/',
      '--store-key-policy', 'content-addressed-v0.3-profile-artifact-sha256',
      '--release-profile', profile.releaseProfile, '--publish-mode', 'immutable-no-replace',
      '--staple-verification-receipt', stapleReceipt.path,
      '--staple-verification-receipt-sha256', stapleReceipt.sha256, '--json'
    ], result(6), publishResponders)
    expect(published.status, published.stderr).toBe(0)
    expect(published.requestCount).toBe(2)
    const step6 = readResult(result(6))
    expect(Object.keys(step6.metrics.outputArtifacts).sort()).toEqual([profile.terminalDmgId, profile.terminalSbomId].sort())
    expect(step6.metrics.outputArtifacts[profile.terminalDmgId].artifactKind).toBe('file')
    expect(step6.metrics.outputArtifacts[profile.terminalSbomId].artifactKind).toBe('file')
    expect(step6.metrics.publishResults.map((entry: any) => entry.artifactId).sort())
      .toEqual([profile.terminalDmgId, profile.terminalSbomId].sort())
    expect(step6.metrics.signedPreStapleSha256).toBe(signedDmg.sha256)
    expect(step6.metrics.notarizedPreStapleSha256).toBe(signedDmg.sha256)
    expect(step6.metrics.immutableStoreUriHash).toBe(sha256('https://artifacts.invalid/release-base/'))
    return step6
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true })
  }
}

describe('P37/P42 E artifact factory', () => {
  it('Commercial100 derives exact public authority paths and hashes from the frozen workspace manifest', async () => {
    const library = await import('../scripts/artifact-factory-lib.mjs')
    const productRoot = mkdtempSync(join(tmpdir(), 'commercial100-workspace-'))
    const engineRoot = join(productRoot, 'engine/.worktrees/release')
    const rootAuthority = join(productRoot, '.worktrees/root-release/docs/planning/RELEASE-ENVIRONMENT-0.3.json')
    const serverAuthority = join(productRoot, 'server/.worktrees/server-release/packages/core/config/commercial-live-public-authority.json')
    try {
      mkdirSync(engineRoot, { recursive: true })
      writeCanonical(rootAuthority, { status: 'configured' })
      writeCanonical(serverAuthority, { schemaVersion: '1.0.0' })
      const workspace = { workspaces: {
        engine: { path: 'engine/.worktrees/release' },
        root: { path: '.worktrees/root-release' },
        server: { path: 'server/.worktrees/server-release' }
      } }
      const environment = library.commercial100AuthorityEnvironment(workspace, engineRoot, {
        JIDO_COMMERCIAL_SUPABASE_ANON_KEY: 'sb_publishable_fixture'
      })
      expect(environment.JIDO_COMMERCIAL_ROOT_AUTHORITY_PATH).toBe(rootAuthority)
      expect(environment.JIDO_COMMERCIAL_ROOT_AUTHORITY_SHA256).toBe(sha256(readFileSync(rootAuthority)))
      expect(environment.JIDO_COMMERCIAL_SERVER_AUTHORITY_PATH).toBe(serverAuthority)
      expect(environment.JIDO_COMMERCIAL_SERVER_AUTHORITY_SHA256).toBe(sha256(readFileSync(serverAuthority)))

      const partial = library.commercial100AuthorityEnvironment(workspace, engineRoot, {
        JIDO_COMMERCIAL_ROOT_AUTHORITY_PATH: rootAuthority
      })
      expect(partial.JIDO_COMMERCIAL_ROOT_AUTHORITY_SHA256).toBeUndefined()
      const explicitEmpty = library.commercial100AuthorityEnvironment(workspace, engineRoot, {
        JIDO_COMMERCIAL_ROOT_AUTHORITY_PATH: ''
      })
      expect(explicitEmpty.JIDO_COMMERCIAL_ROOT_AUTHORITY_PATH).toBe('')
      expect(explicitEmpty.JIDO_COMMERCIAL_ROOT_AUTHORITY_SHA256).toBeUndefined()
      const explicitUndefined = library.commercial100AuthorityEnvironment(workspace, engineRoot, {
        JIDO_COMMERCIAL_SERVER_AUTHORITY_PATH: undefined
      })
      expect(Object.hasOwn(explicitUndefined, 'JIDO_COMMERCIAL_SERVER_AUTHORITY_PATH')).toBe(true)
      expect(explicitUndefined.JIDO_COMMERCIAL_SERVER_AUTHORITY_SHA256).toBeUndefined()
      expect(() => library.commercial100AuthorityEnvironment({ workspaces: {
        ...workspace.workspaces,
        server: { path: '../server-release' }
      } }, engineRoot, {})).toThrow(/server workspace path is invalid/)
    } finally {
      rmSync(productRoot, { recursive: true, force: true })
    }
  })

  it('Commercial100 boundary binds CFBundleExecutable to package producer authority', async () => {
    const library = await import('../scripts/artifact-factory-lib.mjs')
    const fixture = makeFixture(true)
    try {
      expect(() => library.validateCommercial100AppBoundary(fixture.app, 'commercial-100')).not.toThrow()
      const plist = join(fixture.app, 'Contents/Info.plist')
      writeFileSync(plist, readFileSync(plist, 'utf8').replace('自動通訳くん</string>', '別の実行ファイル</string>'))
      writeFileSync(join(fixture.app, 'Contents/MacOS/別の実行ファイル'), Buffer.from('cffaedfe00000000', 'hex'))
      chmodSync(join(fixture.app, 'Contents/MacOS/別の実行ファイル'), 0o755)
      expect(() => library.validateCommercial100AppBoundary(fixture.app, 'commercial-100'))
        .toThrow(/CFBundleExecutable producer binding/)
    } finally {
      rmSync(fixture.dir, { recursive: true, force: true })
    }
  })

  it('AppPackagingManifest rejects a non-executable primary before broker effect', async () => {
    const library = await import('../scripts/artifact-factory-lib.mjs')
    const fixture = makeFixture(true)
    try {
      chmodSync(join(fixture.app, 'Contents/MacOS/自動通訳くん'), 0o644)
      expect(() => library.appPackagingEntries(fixture.app)).toThrow(/container primary missing/)
    } finally {
      rmSync(fixture.dir, { recursive: true, force: true })
    }
  })

  it('artifact result timestamps preserve millisecond ordering against the runner start', async () => {
    const library = await import('../scripts/artifact-factory-lib.mjs')
    expect(library.artifactTimestamp(new Date('2026-08-31T00:25:28.789Z')))
      .toBe('2026-08-31T00:25:28.789Z')
  })

  it('package command surface materializes all exact production catalog commands', () => {
    const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts
    expect(scripts['artifact:personal']).toBe('node scripts/artifact-factory.mjs --factory-profile personal')
    expect(scripts['artifact:commercial-sandbox']).toBe('node scripts/artifact-factory.mjs --factory-profile commercial-sandbox')
    expect(scripts['artifact:commercial-live']).toBe('node scripts/artifact-factory.mjs --factory-profile commercial-live')
    expect(scripts['artifact:commercial-100']).toBe('node scripts/artifact-factory.mjs --factory-profile commercial-100')
    expect(scripts['test:artifact-factory']).toBe('node scripts/run-artifact-factory-fixtures.mjs')
    const factory = readFileSync(join(root, 'scripts/artifact-factory-lib.mjs'), 'utf8')
    expect(factory).not.toContain("resolve('scripts/materialize-whisper-release-assets.mjs')")
    expect(factory).toContain("resolve('scripts/materialize-speaker-release-assets.mjs')")
    expect(factory).toContain("resolve('scripts/build-required-native-helpers.mjs')")
  })

  it('S53-3 app tree copies preserve relative framework symlinks verbatim', async () => {
    const profile = profiles[0]
    const fixture = makeFixture()
    try {
      symlinkSync('Fixture', join(fixture.app, 'Contents/MacOS/FixtureAlias'))
      normalizeFixtureTree(fixture.app)
      const result = join(fixture.dir, 'symlink-build-result.json')
      const built = runSyncStage(profile, fixture, 'build', 0, [
        '--release-profile', profile.releaseProfile, '--domain', profile.domain,
        '--app-entitlements', join(root, 'build/entitlements.mac.plist'),
        '--embedded-pkg', fixture.pkg, '--embedded-pkg-sha256', sha256(readFileSync(fixture.pkg)),
        '--emit-signing-input-descriptor', 'appEntitlements',
        '--emit-app-packaging-manifest', 'appPackagingManifest', '--json'
      ], result)
      expect(built.status, built.stderr).toBe(0)
      const output = readResult(result).metrics.outputArtifacts.unsignedPersonalApp.path
      expect(readlinkSync(join(output, 'Contents/MacOS/FixtureAlias'))).toBe('Fixture')

      const framework = join(fixture.dir, 'FrameworkTree/Fixture.framework')
      mkdirSync(join(framework, 'Versions/A'), { recursive: true })
      writeFileSync(join(framework, 'Versions/A/Fixture'), 'framework-binary')
      symlinkSync('A', join(framework, 'Versions/Current'))
      symlinkSync('Versions/Current/Fixture', join(framework, 'Fixture'))
      normalizeFixtureTree(join(fixture.dir, 'FrameworkTree'))
      const library = await import('../scripts/artifact-factory-lib.mjs')
      const manifest = library.directoryTreeManifest(join(fixture.dir, 'FrameworkTree'))
      expect(manifest.entries).toContainEqual({
        path: 'Fixture.framework/Fixture', kind: 'symlink', mode: '0755', target: 'Versions/Current/Fixture'
      })
    } finally {
      rmSync(fixture.dir, { recursive: true, force: true })
    }
  })

  it('NinjaMic pkg materialization is exact, idempotent, and rejects missing or stale bytes', async () => {
    const fixture = makeFixture()
    try {
      const library = await import('../scripts/artifact-factory-lib.mjs')
      const destination = join(fixture.dir, 'packaged-drivers')
      const pkgSha256 = sha256(readFileSync(fixture.pkg))
      expect(() => library.materializeNinjaMicPackage(join(fixture.dir, 'missing.pkg'), pkgSha256, destination))
        .toThrow('artifact is missing')
      expect(library.materializeNinjaMicPackage(fixture.pkg, pkgSha256, destination).sha256).toBe(pkgSha256)
      expect(library.materializeNinjaMicPackage(fixture.pkg, pkgSha256, destination).sha256).toBe(pkgSha256)
      const materialized = join(destination, 'NinjaMic.pkg')
      writeFileSync(materialized, 'stale-ninjamic-pkg')
      expect(() => library.materializeNinjaMicPackage(fixture.pkg, pkgSha256, destination))
        .toThrow('artifact hash mismatch')
      expect(readFileSync(materialized, 'utf8')).toBe('stale-ninjamic-pkg')
    } finally {
      rmSync(fixture.dir, { recursive: true, force: true })
    }
  })

  it('actual root Commercial100 authorityをexact subjectに通し、dependency profileへのdowngradeを拒否する', async () => {
    const rootAuthority = fixedRootAuthority(root)
    const compatibility = JSON.parse(readFileSync(join(rootAuthority, 'docs/contracts/compatibility.json'), 'utf8'))
    const environment = JSON.parse(readFileSync(join(rootAuthority, 'docs/planning/RELEASE-ENVIRONMENT-0.3.json'), 'utf8'))
    expect(compatibility.crossComponentContracts.Commercial100).toMatchObject({
      contractId: 'Commercial100', releaseTargetId: 'commercial-100',
      dependencyReleaseTargetId: 'commercial-live-initial'
    })
    expect(environment.commercial100).toMatchObject({
      contractId: 'Commercial100', releaseTargetId: 'commercial-100',
      dependencyReleaseTargetId: 'commercial-live-initial'
    })
    const library = await import('../scripts/artifact-factory-lib.mjs')
    expect(library.FACTORY_PROFILES['commercial-100']).toMatchObject({
      releaseProfile: 'commercial-100', domain: 'commercial100'
    })
    const fixture = makeFixture()
    try {
      const profile = profiles.find((candidate) => candidate.key === 'commercial-100')!
      const canonicalArgs = [
        '--factory-profile', profile.key, 'build', ...contextArgs(profile, 0, fixture),
        '--release-profile', profile.releaseProfile, '--domain', profile.domain,
        '--app-entitlements', join(root, 'build/entitlements.mac.plist'),
        '--embedded-pkg', fixture.pkg, '--embedded-pkg-sha256', sha256(readFileSync(fixture.pkg)),
        '--emit-signing-input-descriptor', 'appEntitlements',
        '--emit-app-packaging-manifest', 'appPackagingManifest', '--json'
      ]
      expect(library.parseFactoryInvocation(canonicalArgs).profile.releaseProfile).toBe('commercial-100')
      for (const downgrade of ['commercial-live-initial', 'initial']) {
        const mutated = [...canonicalArgs]
        mutated[mutated.indexOf('--release-profile') + 1] = downgrade
        expect(() => library.parseFactoryInvocation(mutated)).toThrow()
      }
    } finally {
      rmSync(fixture.dir, { recursive: true, force: true })
    }
  })

  it('actual root authorityのcommercial-live-initialをexactに通し、initialへのdowngradeを受理しない', async () => {
    const rootAuthority = fixedRootAuthority(root)
    const compatibility = JSON.parse(readFileSync(join(rootAuthority, 'docs/contracts/compatibility.json'), 'utf8'))
    expect(compatibility.crossComponentContracts.CommercialLiveInitial.releaseTargetId)
      .toBe('commercial-live-initial')
    expect(compatibility.crossComponentContracts.Commercial100.dependencyReleaseTargetId)
      .toBe('commercial-live-initial')

    const library = await import('../scripts/artifact-factory-lib.mjs')
    expect(library.FACTORY_PROFILES['commercial-live']).toMatchObject({
      releaseProfile: 'commercial-live-initial', domain: 'commercialLive'
    })
    const fixture = makeFixture()
    try {
      const live = profiles.find((profile) => profile.key === 'commercial-live')!
      const canonicalArgs = [
        '--factory-profile', live.key, 'build', ...contextArgs(live, 0, fixture),
        '--release-profile', live.releaseProfile, '--domain', live.domain,
        '--app-entitlements', join(root, 'build/entitlements.mac.plist'),
        '--embedded-pkg', fixture.pkg, '--embedded-pkg-sha256', sha256(readFileSync(fixture.pkg)),
        '--emit-signing-input-descriptor', 'appEntitlements',
        '--emit-app-packaging-manifest', 'appPackagingManifest', '--json'
      ]
      expect(library.parseFactoryInvocation(canonicalArgs).profile.releaseProfile)
        .toBe('commercial-live-initial')
      const downgraded = canonicalArgs.map((value) => value === 'commercial-live-initial' ? 'initial' : value)
      expect(() => library.parseFactoryInvocation(downgraded)).toThrow('artifact context mismatch')
    } finally {
      rmSync(fixture.dir, { recursive: true, force: true })
    }
  })

  it('fixture execution cannot be enabled by ambient environment on a production invocation', async () => {
    const fixture = makeFixture()
    try {
      const library = await import('../scripts/artifact-factory-lib.mjs')
      const args = [
        '--factory-profile', 'personal', 'build', ...contextArgs(profiles[0], 0, fixture),
        '--release-profile', 'personal-invite', '--domain', 'personal',
        '--app-entitlements', join(root, 'build/entitlements.mac.plist'),
        '--embedded-pkg', fixture.pkg, '--embedded-pkg-sha256', sha256(readFileSync(fixture.pkg)),
        '--emit-signing-input-descriptor', 'appEntitlements',
        '--emit-app-packaging-manifest', 'appPackagingManifest', '--json'
      ]
      process.env.JIDO_ARTIFACT_FIXTURE_MODE = '1'
      expect(library.parseFactoryInvocation(args).fixtureMode).toBe(false)
      expect(library.parseFactoryInvocation(['--fixture-effect-zero', ...args]).fixtureMode).toBe(true)
    } finally {
      delete process.env.JIDO_ARTIFACT_FIXTURE_MODE
      rmSync(fixture.dir, { recursive: true, force: true })
    }
  })

  it('immutable store URI rejects missing slash and root/base-path substitution', async () => {
    const library = await import('../scripts/artifact-factory-lib.mjs')
    expect(library.parseImmutableStoreUri('https://fixture.invalid/ninjamic/releases/'))
      .toBe('https://fixture.invalid/ninjamic/releases/')
    for (const value of [
      'https://fixture.invalid/ninjamic/releases',
      'https://fixture.invalid/',
      'http://fixture.invalid/ninjamic/releases/',
      'https://fixture.invalid/ninjamic/releases/?replace=1'
    ]) expect(() => library.parseImmutableStoreUri(value)).toThrow()
  })

  it('entitlement descriptor rejects absence, byte drift, every key/type drift, and extras before broker use', async () => {
    const library = await import('../scripts/artifact-factory-lib.mjs')
    const fixture = makeFixture()
    try {
      const exact = {
        'com.apple.security.cs.allow-jit': true,
        'com.apple.security.cs.allow-unsigned-executable-memory': true,
        'com.apple.security.cs.disable-library-validation': true,
        'com.apple.security.device.audio-input': true,
        'com.apple.security.personal-information.calendars': true,
        'com.apple.security.personal-information.addressbook': true
      }
      const originalPath = join(fixture.dir, 'entitlements.json')
      writeCanonical(originalPath, exact)
      const originalSha = sha256(readFileSync(originalPath))
      expect(library.validateEntitlements(originalPath)).toEqual(exact)
      expect(() => library.verifyArtifact(join(fixture.dir, 'missing.plist'), '0'.repeat(64), 'file')).toThrow()
      writeFileSync(originalPath, `${readFileSync(originalPath, 'utf8')} `)
      expect(() => library.verifyArtifact(originalPath, originalSha, 'file')).toThrow('artifact hash mismatch')
      for (const [index, mutated] of [
        Object.fromEntries(Object.entries(exact).slice(1)),
        { ...exact, 'com.apple.security.cs.allow-jit': false },
        { ...exact, 'com.apple.security.cs.allow-jit': 'true' },
        { ...exact, 'com.apple.security.network.client': true }
      ].entries()) {
        const path = join(fixture.dir, `entitlements-mutated-${index}.json`)
        writeCanonical(path, mutated)
        expect(() => library.validateEntitlements(path)).toThrow('app entitlement exact-six policy rejected')
      }
    } finally {
      rmSync(fixture.dir, { recursive: true, force: true })
    }
  })

  it('root CredentialBrokerResponse/v1 exact shape is restored-positive and old self-consistent shape is RED', async () => {
    const library = await import('../scripts/artifact-factory-lib.mjs')
    const expected = {
      sessionId: 'a'.repeat(64), runId: 'fixture-run', stepIndex: 1,
      operationSequenceU64: '1', operationId: 'sign-app', action: 'codesign', outputCount: 1
    }
    const canonical = {
      schemaVersion: '1.0.0', sessionId: expected.sessionId, runId: expected.runId,
      stepIndex: expected.stepIndex, operationSequenceU64: '1', operationId: 'sign-app',
      action: 'codesign', outcome: 'completed', publicResult: { ok: true }, outputs: [{}],
      receipt: { path: '/fixture/receipt', sha256: 'b'.repeat(64) }
    }
    expect(library.validateBrokerResponseEnvelope(canonical, expected)).toBe(canonical)
    expect(() => library.validateBrokerResponseEnvelope({
      ...canonical, requestDigest: 'c'.repeat(64), brokerOperationReceipt: canonical.receipt,
      receipt: undefined
    }, expected)).toThrow('broker response')
    expect(() => library.validateBrokerResponseEnvelope({ ...canonical, runId: 'other-run' }, expected))
      .toThrow('broker response correlation rejected')
  })

  it.each(profiles)('$commandId executes the exact seven-stage fixture with authenticated byte lineage', async (profile) => {
    const terminal = await exerciseSevenStages(profile)
    expect(terminal.commandId).toBe(profile.commandId)
    expect(terminal.stepIndex).toBe(6)
  }, 30_000)

  it.each([
    {
      label: 'runtime resource欠落',
      mutate: (fixture: Fixture) => rmSync(join(
        fixture.app, 'Contents/Resources/commercial-runtime-config.v1.json'
      )),
      reason: 'Commercial100 packaged runtime config is missing'
    },
    {
      label: 'callback scheme drift',
      mutate: (fixture: Fixture) => {
        const path = join(fixture.app, 'Contents/Info.plist')
        writeFileSync(path, readFileSync(path, 'utf8').replace('jidotsuyaku', 'wrong-scheme'))
      },
      reason: 'Commercial100 callback URL declaration rejected'
    }
  ])('Commercial100 $label はbroker前effect 0でsign-appを拒否する', ({ mutate, reason }) => {
    const profile = profiles.find((candidate) => candidate.key === 'commercial-100')!
    const fixture = makeFixture(true)
    try {
      mutate(fixture)
      normalizeFixtureTree(fixture.app)
      const buildResult = join(fixture.dir, 'boundary-build-result.json')
      const built = runSyncStage(profile, fixture, 'build', 0, [
        '--release-profile', profile.releaseProfile, '--domain', profile.domain,
        '--app-entitlements', join(root, 'build/entitlements.mac.plist'),
        '--embedded-pkg', fixture.pkg, '--embedded-pkg-sha256', sha256(readFileSync(fixture.pkg)),
        '--emit-signing-input-descriptor', 'appEntitlements',
        '--emit-app-packaging-manifest', 'appPackagingManifest', '--json'
      ], buildResult)
      expect(built.status, built.stderr).toBe(0)
      const build = readResult(buildResult).metrics
      const rejectedPath = join(fixture.dir, 'boundary-sign-result.json')
      const rejected = runSyncStage(profile, fixture, 'sign-app', 1, [
        '--unsigned-app', build.outputArtifacts.unsignedCommercial100App.path,
        '--unsigned-app-sha256', build.outputArtifacts.unsignedCommercial100App.sha256,
        '--expected-team-id', 'FIXTURETEAM', '--signing-profile-id', 'electron-app-distribution-v1',
        '--entitlements', build.signingInputs.appEntitlements.path,
        '--entitlements-sha256', build.signingInputs.appEntitlements.sha256,
        '--packaging-manifest', build.signingInputs.appPackagingManifest.path,
        '--packaging-manifest-sha256', build.signingInputs.appPackagingManifest.sha256,
        '--require-signable-set-exact', '--require-entitlements-exact', '--require-hardened-runtime',
        '--require-secure-timestamp', '--require-microphone-usage-description', '--verify-deep-strict', '--json'
      ], rejectedPath)
      expect([1, 64]).toContain(rejected.status)
      expect(readResult(rejectedPath).metrics.blocked).toMatchObject({ externalEffects: 0 })
      expect(readResult(rejectedPath).metrics.blocked.reason).toContain(reason)
    } finally {
      rmSync(fixture.dir, { recursive: true, force: true })
    }
  })

  it('valid sign-app without FD3 produces a durable typed external-owner blocker and no signed output', () => {
    const profile = profiles[0]
    const fixture = makeFixture()
    try {
      const buildResult = join(fixture.dir, 'build-result.json')
      const built = runSyncStage(profile, fixture, 'build', 0, [
        '--release-profile', profile.releaseProfile, '--domain', profile.domain,
        '--app-entitlements', join(root, 'build/entitlements.mac.plist'),
        '--embedded-pkg', fixture.pkg, '--embedded-pkg-sha256', sha256(readFileSync(fixture.pkg)),
        '--emit-signing-input-descriptor', 'appEntitlements',
        '--emit-app-packaging-manifest', 'appPackagingManifest', '--json'
      ], buildResult)
      expect(built.status, built.stderr).toBe(0)
      const build = readResult(buildResult).metrics
      const blockedPath = join(fixture.dir, 'blocked.json')
      const blocked = runSyncStage(profile, fixture, 'sign-app', 1, [
        '--unsigned-app', build.outputArtifacts.unsignedPersonalApp.path,
        '--unsigned-app-sha256', build.outputArtifacts.unsignedPersonalApp.sha256,
        '--expected-team-id', 'FIXTURETEAM', '--signing-profile-id', 'electron-app-distribution-v1',
        '--entitlements', build.signingInputs.appEntitlements.path,
        '--entitlements-sha256', build.signingInputs.appEntitlements.sha256,
        '--packaging-manifest', build.signingInputs.appPackagingManifest.path,
        '--packaging-manifest-sha256', build.signingInputs.appPackagingManifest.sha256,
        '--require-signable-set-exact', '--require-entitlements-exact', '--require-hardened-runtime',
        '--require-secure-timestamp', '--require-microphone-usage-description', '--verify-deep-strict', '--json'
      ], blockedPath, {}, false)
      expect(blocked.status).toBe(2)
      expect(readResult(blockedPath).metrics.blocked).toEqual({
        externalEffects: 0, reason: 'framed FD3 Developer ID Application broker session unavailable', stageId: 'sign-app'
      })
    } finally {
      rmSync(fixture.dir, { recursive: true, force: true })
    }
  })

  it('AppPackagingManifest closed-shape mutation is rejected before the FD3 effect boundary', () => {
    const profile = profiles[0]
    const fixture = makeFixture()
    try {
      const buildResult = join(fixture.dir, 'build-result.json')
      expect(runSyncStage(profile, fixture, 'build', 0, [
        '--release-profile', profile.releaseProfile, '--domain', profile.domain,
        '--app-entitlements', join(root, 'build/entitlements.mac.plist'),
        '--embedded-pkg', fixture.pkg, '--embedded-pkg-sha256', sha256(readFileSync(fixture.pkg)),
        '--emit-signing-input-descriptor', 'appEntitlements',
        '--emit-app-packaging-manifest', 'appPackagingManifest', '--json'
      ], buildResult).status).toBe(0)
      const build = readResult(buildResult).metrics
      const packagingPath = build.signingInputs.appPackagingManifest.path
      writeCanonical(packagingPath, { ...readResult(packagingPath), injectedSelfClaim: true })
      const blockedPath = join(fixture.dir, 'mutation-result.json')
      const mutated = spawnSync(process.execPath, [
        cli, '--factory-profile', profile.key, 'sign-app', ...contextArgs(profile, 1, fixture),
        '--unsigned-app', build.outputArtifacts.unsignedPersonalApp.path,
        '--unsigned-app-sha256', build.outputArtifacts.unsignedPersonalApp.sha256,
        '--expected-team-id', 'FIXTURETEAM', '--signing-profile-id', 'electron-app-distribution-v1',
        '--entitlements', build.signingInputs.appEntitlements.path,
        '--entitlements-sha256', build.signingInputs.appEntitlements.sha256,
        '--packaging-manifest', packagingPath,
        '--packaging-manifest-sha256', sha256(readFileSync(packagingPath)),
        '--require-signable-set-exact', '--require-entitlements-exact', '--require-hardened-runtime',
        '--require-secure-timestamp', '--require-microphone-usage-description', '--verify-deep-strict', '--json'
      ], {
        cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe', 'ignore'],
        env: { ...process.env, NINJAMIC_RESULT_PATH: blockedPath, NINJAMIC_BROKER_FD: '3' }
      })
      expect(mutated.status).toBe(1)
      expect(readResult(blockedPath).metrics.blocked.reason).toContain('AppPackagingManifest closed shape rejected')
      expect(readResult(blockedPath).metrics.blocked.externalEffects).toBe(0)
    } finally {
      rmSync(fixture.dir, { recursive: true, force: true })
    }
  })

  it('atomic result publication never overwrites a pre-existing path', () => {
    const profile = profiles[0]
    const fixture = makeFixture()
    try {
      const result = join(fixture.dir, 'existing-result.json')
      writeFileSync(result, 'owner-bytes')
      const attempted = runSyncStage(profile, fixture, 'build', 0, [
        '--release-profile', profile.releaseProfile, '--domain', profile.domain,
        '--app-entitlements', join(root, 'build/entitlements.mac.plist'),
        '--embedded-pkg', fixture.pkg, '--embedded-pkg-sha256', sha256(readFileSync(fixture.pkg)),
        '--emit-signing-input-descriptor', 'appEntitlements',
        '--emit-app-packaging-manifest', 'appPackagingManifest', '--json'
      ], result)
      expect(attempted.status).toBe(64)
      expect(readFileSync(result, 'utf8')).toBe('owner-bytes')
    } finally {
      rmSync(fixture.dir, { recursive: true, force: true })
    }
  })
})

describe('S52-8 appPackagingEntries: 単体実行ヘルパーの署名entitlements', () => {
  it('Mach-O実行ヘルパーはexact-profile、ライブラリ(.dylib/.node)はnoneで署名対象にする', async () => {
    const { appPackagingEntries } = await import('../scripts/artifact-factory-lib.mjs')
    const dir = mkdtempSync(join(tmpdir(), 'jido-packaging-entries-'))
    try {
      const app = join(dir, 'Fixture.app')
      mkdirSync(join(app, 'Contents/MacOS'), { recursive: true })
      mkdirSync(join(app, 'Contents/Resources/vendor/bin'), { recursive: true })
      writeFileSync(join(app, 'Contents/Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>Fixture</string>
      </dict></plist>`)
      writeFileSync(join(app, 'Contents/MacOS/Fixture'), Buffer.from('cffaedfe00000000', 'hex'))
      chmodSync(join(app, 'Contents/MacOS/Fixture'), 0o755)
      writeFileSync(join(app, 'Contents/Resources/vendor/bin/audio-feed'), Buffer.from('cffaedfe11111111', 'hex'))
      writeFileSync(join(app, 'Contents/Resources/vendor/bin/libwhisper.dylib'), Buffer.from('cffaedfe22222222', 'hex'))
      normalizeFixtureTree(app)
      const entries = appPackagingEntries(app)
      const byPath = new Map(entries.map((entry: { path: string }) => [entry.path, entry]))
      expect((byPath.get('Contents/Resources/vendor/bin/audio-feed') as { entitlementMode: string }).entitlementMode)
        .toBe('exact-profile')
      expect((byPath.get('Contents/Resources/vendor/bin/libwhisper.dylib') as { entitlementMode: string }).entitlementMode)
        .toBe('none')
      expect((byPath.get('.') as { entitlementMode: string }).entitlementMode).toBe('exact-profile')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('S52-9 assertNinjaMicPkgDistributable: 配布不能pkgのfail-fast', () => {
  it('sidecar欠落・distributionAllowed:false は拒否し、trueは通す', async () => {
    const { assertNinjaMicPkgDistributable } = await import('../scripts/artifact-factory-lib.mjs')
    const dir = mkdtempSync(join(tmpdir(), 'jido-ninjamic-gate-'))
    try {
      const pkg = join(dir, 'NinjaMic.pkg')
      writeFileSync(pkg, 'fixture-pkg')
      expect(() => assertNinjaMicPkgDistributable(pkg)).toThrow(/lineage sidecar/)
      writeFileSync(`${pkg}.build.json`, JSON.stringify({ distributionAllowed: false }))
      expect(() => assertNinjaMicPkgDistributable(pkg)).toThrow(/not distribution-approved/)
      writeFileSync(`${pkg}.build.json`, JSON.stringify({ distributionAllowed: true }))
      expect(() => assertNinjaMicPkgDistributable(pkg)).not.toThrow()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
