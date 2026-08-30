#!/usr/bin/env node
// audio-record(独立HALクライアントWAV録音ヘルパー)をソースから再ビルドし系譜manifestを書く。方式はP23系譜方式。
import { buildNativeHelperById } from './build-native-lib.mjs'

buildNativeHelperById('audio-record', import.meta.filename)
