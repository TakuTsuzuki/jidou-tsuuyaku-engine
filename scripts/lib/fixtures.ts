/**
 * テスト音声フィクスチャの共通生成・読込(scripts/e2e/run.ts と test-listen-local.ts で共用)。
 * macOS標準の say + afconvert で 16kHz mono PCM16 のWAVを合成する。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** sayの音声名は日英で切り替える(例: en='Samantha', ja='Kyoko') */
export function synthesizeWav(voice: string, text: string, outPath: string): string {
  const aiff = join(tmpdir(), `fixture-${process.pid}-${Date.now()}.aiff`)
  try {
    execFileSync('/usr/bin/say', ['-v', voice, '-o', aiff, text])
    execFileSync('/usr/bin/afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', aiff, outPath])
  } finally {
    if (existsSync(aiff)) unlinkSync(aiff)
  }
  return outPath
}

/**
 * WAVからPCM16データ部を取り出す(RIFFチャンク走査)。
 * `.subarray(44)` 決め打ちは afconvert が LIST 等の追加チャンクを吐くと壊れるため使わない
 */
export function readPcm16(wavPath: string): Buffer {
  const wav = readFileSync(wavPath)
  if (wav.length < 12 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error(`not a WAV file: ${wavPath}`)
  }
  for (let offset = 12; offset + 8 <= wav.length; ) {
    const id = wav.toString('ascii', offset, offset + 4)
    const size = wav.readUInt32LE(offset + 4)
    const body = offset + 8
    if (id === 'data') return wav.subarray(body, Math.min(body + size, wav.length))
    offset = body + size + (size % 2)
  }
  throw new Error(`no data chunk in WAV: ${wavPath}`)
}

/** 生成先ディレクトリを確保して合成する(既存ファイルは使い回す) */
export function ensureFixture(dir: string, name: string, voice: string, text: string): string {
  mkdirSync(dir, { recursive: true })
  const path = join(dir, name)
  if (!existsSync(path)) synthesizeWav(voice, text, path)
  return path
}
