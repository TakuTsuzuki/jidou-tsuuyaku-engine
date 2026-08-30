#!/usr/bin/env node
// audio-feed(マイク直取込ヘルパー)をソースから再ビルドし系譜manifestを書く。方式はP23系譜方式。
import { buildNativeHelperById } from './build-native-lib.mjs'

buildNativeHelperById('audio-feed', import.meta.filename)
