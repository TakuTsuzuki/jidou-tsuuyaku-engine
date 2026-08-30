#!/usr/bin/env node
// fn-listener(PTT監視helper)をソースから再ビルドし系譜manifestを書く。
import { buildNativeHelperById } from './build-native-lib.mjs'

buildNativeHelperById('fn-listener', import.meta.filename)
