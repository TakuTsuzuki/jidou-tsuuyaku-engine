import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// Compile the production decoder with only its device read substituted. No HAL
// device, microphone, driver install or user preference is touched by this test.
describe.skipIf(process.platform !== 'darwin')('S6-7 native NinjaMic writer identity', () => {
  let directory: string
  let binary: string
  beforeAll(() => {
    directory = mkdtempSync(join(tmpdir(), 'jido-native-token-'))
    binary = join(directory, 'token-test')
    const source = readFileSync(resolve('scripts/audio-play.swift'), 'utf8')
    const entry = '\nlet args = CommandLine.arguments\n'
    expect(source.split(entry)).toHaveLength(2)
    const native = source.split(entry)[0]
      .replace('private func getDeviceProperty(', 'private func unusedDeviceProperty(')
    writeFileSync(join(directory, 'main.swift'), native + `
private func getDeviceProperty(_ device: AudioDeviceID, selector: String, size: Int) throws -> Data {
    precondition(selector == "nmws" && size == 32)
    var data = Data(base64Encoded: CommandLine.arguments[1])!
    if CommandLine.arguments[2] != "absent" {
        var pid = (getpid() + (CommandLine.arguments[2] == "foreign" ? 1 : 0)).littleEndian
        withUnsafeBytes(of: &pid) { data.replaceSubrange(20..<24, with: $0) }
    }
    return data
}
do {
    let (token, _) = try currentNinjaMicWriterDiagnostics(0)
    print("accepted \\(token.clientId) \\(token.generation)")
} catch {
    fputs("rejected: \\(error)\\n", stderr)
    exit(1)
}
`)
    execFileSync('swiftc', ['-O', join(directory, 'main.swift'), '-o', binary], { timeout: 60_000 })
  }, 70_000)
  afterAll(() => { if (directory) rmSync(directory, { recursive: true, force: true }) })

  const check = (clientId: number, generation = 9, phase = 1, process = 'self') => {
    const bytes = Buffer.alloc(32)
    ;[1, 32, phase, clientId, generation, 0].forEach((value, index) => bytes.writeUInt32LE(value, index * 4))
    return spawnSync(binary, [bytes.toString('base64'), process], { encoding: 'utf8', timeout: 5_000 })
  }

  it.each([1, 0xffff_ffff])('accepts HAL client ID %i with its live process and generation', (clientId) => {
    const result = check(clientId)
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout.trim()).toBe(`accepted ${clientId} 9`)
  })
  it('rejects reserved HAL host ID zero even with its own PID and a nonzero generation', () => {
    expect(check(0, 9, 1, 'self').status).toBe(1)
  })
  it.each([0, 2])('rejects non-owned phase %i even with a populated token', (phase) => {
    expect(check(1, 9, phase).status).toBe(1)
  })
  it('rejects a zero generation and a foreign or absent owner process', () => {
    expect(check(1, 0).status).toBe(1)
    expect(check(1, 9, 1, 'foreign').status).toBe(1)
    expect(check(1, 9, 1, 'absent').status).toBe(1)
  })
})
