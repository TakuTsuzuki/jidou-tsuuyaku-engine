---
id: engine/runlog-t99
type: handover
status: active
tags: [stt, translate, simul, consecutive, billing, ipc, e2e, release]
updated: 2026-08-19
---

# RUNLOG — T99 Commercial relay client + fail-open

> **役割**: T99実装と検証の実行記録。wire契約の正はroot
> [AsyncAPI](../../../docs/contracts/asyncapi.yaml) / [OpenAPI](../../../docs/contracts/openapi.yaml)、
> engine挙動の正は[SPECS S39](../SPECS.md#s39-commercial-relay-client-t99)。
> **更新条件**: T99の実装・検証結果・PM受入結果が変わるとき。

## Scope / rules

- packet: T99。Commercial relay client、HTTP session lifecycle、provider差し込み、mode/language session交換、quota/UI通知、S32型縮退・復帰。
- related CORE: **CORE-0/0b**(同種cloud直結を全列挙し、Commercialだけcompile-time差し替え)、**CORE-1**(mode/lane表更新)、**CORE-2**(capture/AudioJournal無変更)、**CORE-4**(ClientAudio=PCM16/16kHz mono、StartSessionRequest language必須)、**CORE-5**(zhテスト)、**CORE-6**(接続・課金障害で会議を止めない)。
- related AP: **AP-03**(lane直列化を戻さない)、**AP-17**(Personal bundle残渣検査)、**AP-24**(interfaceだけ作らずListen/逐次/liveの本番生成点を実際に移行)。

## Result

- `src/main/commercial/relay/`にAsyncAPI v1 WS client、OpenAPI session client、meeting coordinatorを実装した。BearerはHTTP/Upgrade headerだけ、WS queryは4項、heartbeat=10秒、server最大seq ACK、同一replay許容・改変拒否、stale token refresh、takeover/異常断backoffを持つ。`session_ended(replaced)`は接続だけを再取得し、回復可能なterminal理由はlogical sessionを再作成する。
- 1 meeting=1 logical session。Listen開始は`listen`、逐次開始は`consecutive`、同時開始は`simul`へ、終了時は`listen`へ同じmeeting_idでsessionを交換する。言語変更も同じ規則。交換中のPCMはcoordinatorが保留する。
- relayを`SttProvider` / push型`TranslationProvider` / `RealtimeTranslationSession`として既存Listen・逐次・liveへ注入した。Personal/BYOKはoptional注入口がnullなので従来OpenAI直結。Commercial relay構成では残存BYOK keyを削除し、providerへ直接接続しない。
- relay断・stale・quotaはcloud laneだけを不活性化する。Listen sessionへerrorを届けて既存AudioJournal+health restartからwhisperへ縮退し、live/逐次realtimeはidleへ戻る。WS readyでListen STTをrelayへ戻す。`quota_warning`/`purchase_prompt`/`quota_exhausted`はstatusとCommercial quota再取得IPCへ通知し、`usage_evidence`を受理・ACKする。

## CORE-0 same-class audit

| 同じ性質の箇所 | T99の扱い |
|---|---|
| Listen remote/my STT | CommercialだけRelay SttProviderへ。Personal直結とlocal whisperは残す |
| Listen字幕翻訳 | Commercial relay translation_resultをpush providerから既存TranslationUpdateへ。relay時の二重LLM翻訳は抑止 |
| 逐次音声→音声 | RealtimeTranslationSession factoryを本番生成点へ注入。relay flush=`lane:my` |
| 同時通訳realtime | 同じfactoryをliveの本番生成点へ注入。死んだ別adapterは作らない(AP-24) |
| 議事録/LiveMinutes/profile/テキスト直接発話 | relay契約に該当eventがないため、CommercialではOpenAI keyを使わずApple側へ縮退。Personalは不変 |
| capture/AudioJournal/gateSttEvent | 変更しない。relayはSTT providerより後段だけ |

## TDD and verification

| 条件 | コマンド | 出力要約 |
|---|---|---|
| TDD red 1 | `npx vitest run tests/relay.test.ts` (protocol実装前) | module not foundでsuite failed |
| TDD green 1 | `npx vitest run tests/relay.test.ts` | `7 passed`(request/DTO/seq/ACK/close/縮退) |
| TDD red 2 | 同testへHTTP/WS境界2件を追加して実装前実行 | `http` module not foundでsuite failed |
| TDD green 2 | `npx vitest run tests/relay.test.ts` | `9 passed`(HTTP回復、Bearer、heartbeat、stale再接続を追加) |
| 契約再監査TDD red | terminal `session_ended`裁定を追加して実装前実行 | `2 failed / 8 passed`(`replaced`がstop、終端判定が未実装) |
| 契約再監査TDD green | `npx vitest run tests/relay.test.ts` | `1 file / 10 passed` |
| 影響範囲(最終) | `npx vitest run tests/relay.test.ts tests/commercial.test.ts tests/sttFailOpen.test.ts tests/openaiSpeech.test.ts tests/speakSession.test.ts tests/liveSimulRecovery.test.ts` | `6 files / 47 passed` |
| Commercial compile build | `JIDO_EDITION=commercial npx electron-vite build` | exit 0。Commercial main/renderer build成功 |
| fail-open変異red | availability reducerの`unavailable`を一時的にno-op化して`npx vitest run tests/relay.test.ts` | `1 failed / 8 passed`。縮退状態の退行を検出 |
| fail-open変異復元 | reducerを復元して`npx vitest run tests/relay.test.ts` | `1 file / 9 passed`(後続の終端裁定追加前) |
| 型 | `npm run typecheck` | exit 0 |
| 文書 | `npm run check:docs` | `OK: 228 Markdown、78 metadata ID、2 manifest、governance v2` |
| Personal build | `npm run build:personal` | exit 0。Personal main/renderer compile、app生成、内包preflight成功 |
| Personal bundle分離 | `npm run preflight:dist -- --edition=personal` | exit 0。main/renderer manifest=`personal`、forbidden commercial codeなし |
| 差分衛生 | `git diff --check` | exit 0 |
| 全unit(最終) | `npm test` | `88 files passed / 775 tests passed`、既存`serverPool.test.ts` 3件だけlocalhost bind不可でtimeout |
| serverPool単独再現 | `npx vitest run tests/serverPool.test.ts` | 同じ3件timeout。T97/T98 RUNLOG既知のsandbox localhost `EPERM`クラス |

## PM acceptance / skips

- PM実行: V系E2E + WS断注入。T99ではscripts/e2eを変更していない。注入点はrelay test doubleまたはserver側socket切断で、確認事項はremote capture継続、whisper縮退、逐次local再利用、live停止、ready後のrelay復帰。
- このsandboxではlocalhost listenerが禁止されるため、`npm test`全体の既存serverPool 3件は未達。実行していないE2E・全unit緑を確認済みとは書かない。
- commit / pushは行わない。

## PM受け入れ記録(2026-08-19)

- 全数再実行: unit **778/778緑**(serverPool含む=sandbox外)・typecheck・check:docs・
  build:personal+preflight:dist(commercial残渣ゼロ)・git diff --check 全緑
- **E2E全suite緑**(V1/V2/V5/V8/V11+zh。V8 live: rtAudioBytes=134400, underrun=0)=
  既存経路の無退行を実機確認
- 差分精読: relay注入はinterface境界(SttProvider/TranslationProvider/
  RealtimeTranslationSession factory)のoptional注入で、Personal経路は構造的に不変。
  CORE-1表更新・S39追加・CORE-0同クラス監査表・fail-open変異テストを確認
- **繰り越し(T100の検収対象)**: relay実接続でのE2E(ローカルserver+engine commercialの
  vertical slice)とWS断注入は、serverプロセス起動を伴うためT100統合検証で実施する
