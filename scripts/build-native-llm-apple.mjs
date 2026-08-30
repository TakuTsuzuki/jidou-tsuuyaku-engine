#!/usr/bin/env node
// llm-apple(Apple Foundation Models helper)を再ビルドし系譜manifestを書く。
import { buildNativeHelperById } from './build-native-lib.mjs'

buildNativeHelperById('llm-apple', import.meta.filename)
