#!/usr/bin/env node
// translate-apple(Apple Translation helper)を再ビルドし系譜manifestを書く。
import { buildNativeHelperById } from './build-native-lib.mjs'

buildNativeHelperById('translate-apple', import.meta.filename)
