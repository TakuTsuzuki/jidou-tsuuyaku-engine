#!/usr/bin/env node
// calendar-apple(S73 macOS カレンダー EventKit helper)を再ビルドし系譜manifestを書く。
import { buildNativeHelperById } from './build-native-lib.mjs'

buildNativeHelperById('calendar-apple', import.meta.filename)
