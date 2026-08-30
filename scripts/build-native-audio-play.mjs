#!/usr/bin/env node
// audio-play(仮想マイク送出ヘルパー)をソースから再ビルドし系譜manifestを書く。方式はP23系譜方式。
import { buildNativeHelperById } from './build-native-lib.mjs'

buildNativeHelperById('audio-play', import.meta.filename)
