#!/usr/bin/env node
// ninjamic-diagnostics(仮想マイク診断ヘルパー)をソースから再ビルドし系譜manifestを書く。方式はP23系譜方式。
import { buildNativeHelperById } from './build-native-lib.mjs'

buildNativeHelperById('ninjamic-diagnostics', import.meta.filename)
