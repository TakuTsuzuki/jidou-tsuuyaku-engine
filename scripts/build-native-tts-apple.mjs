#!/usr/bin/env node
// tts-apple(Apple AVSpeech helper)を再ビルドし系譜manifestを書く。
import { buildNativeHelperById } from './build-native-lib.mjs'

buildNativeHelperById('tts-apple', import.meta.filename)
