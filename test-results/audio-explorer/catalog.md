# 音声経路の継ぎ目カタログ(2026-09-28T06:59:19.781Z)

設計: [AUDIO-MEETING-RECONCILER-BOUNDARY](../../docs/design/AUDIO-MEETING-RECONCILER-BOUNDARY-2026-09-17.md) §3/§6。
**継ぎ目を数え、増えたら落とす**ための表。減らすのは移行(同 §5 段 1)の仕事。

- X1 撃ちっぱなしの効果: void 33 / 握り潰す catch 5
- X2 期限の無い helper 待ち: 0(audioSetup の helper 実行は実装側で 有界)
- X3 枯渇の分岐: 3(うち利用者通知なし **0**)
- X6 戻り方が二通りの port: 6(audioDeviceStatus, close, closeLive, ensureMicAccess, readWriterDiagnostics, requestRouteOff)

## X1 撃ちっぱなしの効果(void)

| 場所 | 関数 | 呼び出し |
|---|---|---|
| src/main/audio/micSession.ts:168 | sync | `void this.startFeed()` |
| src/main/audio/micSession.ts:266 | onSilentWindow | `void this.startFeed()` |
| src/main/audio/micSession.ts:326 | handleExit | `if (this.desired() && !this.running && !this.resolving) void this.startFeed()` |
| src/main/audio/micSession.ts:335 | ensureWatch | `void this.watchTick()` |
| src/main/audio/pcmPlayer.ts:219 | ? | `void mixer.openRoute(this.routeSequence).then(() => {` |
| src/main/audio/pcmPlayer.ts:397 | pumpFixedBridge | `void mixer.submitSourceChunk(sequence, samples).then((outcome) => {` |
| src/main/audio/pcmPlayer.ts:412 | pumpFixedBridge | `void mixer.finishSource(sequence).then((outcome) => {` |
| src/main/audio/pcmPlayer.ts:428 | sealFixedBridge | `void mixer.sealAndDrain().then((report) => {` |
| src/main/audioSetup.ts:122 | read | `void this.send(session, request).catch((error: unknown) => {` |
| src/main/runtime/AudioRuntime.ts:186 | restartListenTap | `void listenTapLifecycle?.restart().then((result) => {` |
| src/main/runtime/AudioRuntime.ts:312 | ? | `void simultaneousFaultStop().catch((error: unknown) => {` |
| src/main/runtime/AudioRuntime.ts:715 | bootDiagnostics | `void startDebugServer(listen, speak, {` |
| src/main/runtime/AudioRuntime.ts:724 | bootDiagnostics | `if (!languageUiParityRun) void ensureMicAccess()` |
| src/main/runtime/AudioRuntime.ts:1098 | ? | `void audioDeviceStatus().then(publishDeviceStatus).catch(() => {})` |
| src/main/runtime/MeetingRuntimeCoordinator.ts:186 | settled | `void run.then(settled, settled)` |
| src/main/runtime/MeetingRuntimeCoordinator.ts:222 | settled | `void promise.then(settled, settled)` |
| src/main/runtime/MeetingRuntimeCoordinator.ts:349 | ? | `void owned.promise.then(` |
| src/main/speak.ts:286 | ? | `exitRoute: () => { void this.requestRouteOff() },` |
| src/main/speak.ts:302 | ? | `void this.aiAudio.commitUtterance(id)` |
| src/main/speak.ts:394 | beginRecording | `void this.startConsecutiveRecording(token)` |
| src/main/speak.ts:695 | requestRouteOff | `void settled.finally(() => { if (this.pendingRouteOff === settled) this.pendingRouteOff = null })` |
| src/main/speak.ts:857 | ? | `void this.requestRouteOff()` |
| src/main/speak.ts:1040 | settleDelivery | `if (this.phaseNow() === 'idle') void this.requestRouteOff()` |
| src/main/speak.ts:1049 | cancel | `void this.cancelNow(true, 'aborted', result).catch((error: unknown) => {` |
| src/main/speak.ts:1095 | stopLiveInputForLanguageSwap | `void this.aiAudio.closeLive()` |
| src/main/speak.ts:1159 | sendTtsAudio | `void this.playback.playTts(Buffer.from(buf)).catch((err: unknown) => {` |
| src/main/speak.ts:1311 | setState | `if (s.phase === 'idle' && previousPhase !== 'idle') void this.requestRouteOff()` |
| src/main/speak.ts:1329 | armVirtualMicHealthCheck | `void this.checkVirtualMicHealth()` |
| src/main/speak.ts:1409 | recoverFromTimeout | `void this.cancelNow(true, 'stalled').catch((error: unknown) => {` |
| src/main/speak/consecutive.ts:235 | ? | `void stt.close()` |
| src/main/speak/consecutive.ts:508 | stopAndTranslate | `void Promise.resolve(this.stt?.flush?.()).catch(reject)` |
| src/main/speak/playback.ts:374 | ensureStreamSink | `void this.spawnStream(name).finally(() => { this.resolving = false })` |
| src/main/speak/playback.ts:615 | readWriterDiagnostics | `void this.readWriterDiagnostics().then((after) => {` |

## X1 握り潰す catch

| 場所 | 関数 | 呼び出し |
|---|---|---|
| src/main/runtime/AudioRuntime.ts:202 | openMicPrivacySettings | `.catch(() => {})` |
| src/main/runtime/AudioRuntime.ts:841 | ? | `await restoreDefaultProcessingMode().catch(() => undefined)` |
| src/main/runtime/AudioRuntime.ts:848 | ? | `boostMeetingStart.catch(() => undefined)` |
| src/main/runtime/AudioRuntime.ts:862 | ? | `await restoreDefaultProcessingMode().catch(() => undefined)` |
| src/main/runtime/AudioRuntime.ts:1098 | ? | `void audioDeviceStatus().then(publishDeviceStatus).catch(() => {})` |

## X2 期限の無い helper 待ち

| 場所 | 関数 / helper | 呼び出し |
|---|---|---|

## X3 枯渇の分岐

| 場所 | 関数 / 通知 | 分岐 |
|---|---|---|
| src/main/audio/micSession.ts:315 | handleExit / 通知あり | `if (this.restartCount >= (this.opts.maxRestartsPerMinute ?? 6)) {` |
| src/main/speak/live.ts:322 | recordFailure / 通知あり | `if (this.failures >= 3) {` |
| src/main/speak/voiceAgent.ts:196 | scheduleRestart / 通知あり | `if (this.restartCount >= MAX_RESTARTS_PER_MINUTE) {` |

## X6 戻り方が二通りの port(同じ関数が await と void の両方で呼ばれる)

- `audioDeviceStatus` — void: src/main/runtime/AudioRuntime.ts:1098
- `close` — void: src/main/speak/consecutive.ts:235
- `closeLive` — void: src/main/speak.ts:1095
- `ensureMicAccess` — void: src/main/runtime/AudioRuntime.ts:724
- `readWriterDiagnostics` — void: src/main/speak/playback.ts:615
- `requestRouteOff` — void: src/main/speak.ts:286, src/main/speak.ts:857, src/main/speak.ts:1040, src/main/speak.ts:1311
