#!/usr/bin/env node
// audio-setup(CoreAudioデバイス操作helper)を再ビルドし系譜manifestを書く。
import { buildNativeHelperById } from './build-native-lib.mjs'

buildNativeHelperById('audio-setup', import.meta.filename)
