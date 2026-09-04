#!/usr/bin/env node
// Commercial/Personalの配布バンドルに必要なMach-O helperを、
// NATIVE_HELPERSの単一required setから署名前に全てmaterializeする。
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { NATIVE_HELPERS } from './build-native-lib.mjs'

const root = resolve(import.meta.dirname, '..')
for (const artifactId of Object.keys(NATIVE_HELPERS)) {
  execFileSync(process.execPath, [resolve(root, `scripts/build-native-${artifactId}.mjs`)], {
    cwd: root,
    stdio: 'inherit'
  })
}
execFileSync(process.execPath, [resolve(root, 'scripts/build-native-audio-aec.mjs')], {
  cwd: root,
  stdio: 'inherit'
})
