#!/usr/bin/env node
// audio-tap(システム出力タップヘルパー)をソースから再ビルドし系譜manifestを書く。方式はP23系譜方式。
import { buildNativeHelperById } from './build-native-lib.mjs'

buildNativeHelperById('audio-tap', import.meta.filename)
