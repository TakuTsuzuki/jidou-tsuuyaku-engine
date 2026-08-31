---
id: engine/runlog-commercial-keychain-startup-2026-08-31
type: review
status: active
tags: [commercial, release, startup, keychain, audit]
updated: 2026-09-01
---

# RUNLOG — Commercial Keychain startup isolation

> **役割**: baseline `a7754a43871c6dddbb446ff25be27b33263533e5`で確認した
> Commercial初回window表示前の同期Keychain待ちと、その最小修正・検証の証跡。
> 現行仕様は[S55](../SPECS.md)。

## Frozen finding / bounded AuditPlan

- installed appのsampleは、main window 0のまま1,590/1,590 sampleが
  `SecItemCopyMatching`→`SecKeychainItemCopyContent`で待っていた。sampleのsecret marker scanは0件で、
  必要なstackだけを読んだ。
- legacy `openai-api-key.bin`はCommercialでもwindow生成前の`loadSettings()`から同期decryptされていた。
  さらに`createCockpit()`内で同じreadを繰り返し、pre-window purchase recoveryのasync関数も最初の
  `await`より前にCommercial tokenを同期readしていた。screen content protectionは原因ではなかった。
- AuditPlanはK0/K2/K5/K6とS4 loss（起動不能）に限定した。先にwindowをbounded表示し、その後だけ
  credentialを隔離processでtimeout付きhydrateする。network/login/sign/notary/deploy/payment effectは対象外とした。

## Changed mechanism

- Commercialの初期settings readはPersonal OpenAI credentialをdeferし、`createCockpit()`は渡された
  settings snapshotだけでhidden windowを構築して`show()`する。window表示callbackから初めて
  Commercial credential hydrationとpurchase recoveryを開始する。
- credential read/decryptは同一実行ファイルの隔離Electron workerへ移した。workerは親PIDの実行ファイルを
  exact realpath照合してからだけKeychainへ触れ、親のexact userDataをclosed/bounded stdin envelopeで受ける。
  build後もbootstrap/worker/full mainを別chunkへ保ち、worker flagではfull mainを評価しない。stdout envelopeとstderrを
  boundedにし、外部からの直接起動は拒否する。
- main側はtimeout時にworkerをabortし、遅延完了をgenerationで無視する。tokenはstrict validation後にmemoryへだけ反映し、
  `loading/available/missing/unavailable`をUIへ渡す。locked/legacy/ACL promptで失敗してもsigned-outを維持し、
  `loading`中だけbounded pollして終端を反映する。fail-visible messageを表示しつつlogin buttonは有効のままにする。
- Personalは従来どおり同期credential readを維持し、Personal bundleへCommercial worker/config graphを混入させない。

## TDD / verification

| 条件 | コマンド | 結果 |
|---|---|---|
| RED | `npx vitest run tests/commercialCredentialStartup.test.ts` | credential hydration module欠落で意図どおりfail |
| focused GREEN | `npx vitest run tests/commercialCredentialStartup.test.ts tests/settingsStore.test.ts tests/commercial.test.ts tests/commercialAdmission.test.tsx tests/commercialBootstrap.test.ts tests/credentialsS39.test.ts tests/helperProcesses.test.ts tests/packaging.test.ts tests/languagePreferencesAutoTitle.test.ts` | 9 files / 124 tests PASS。timeout/late completion、truthful signed-out、login enabled、safeStorage/network/login effect 0、production wiringを含む |
| actual build / legacy / path binding | `JIDO_LEGACY_OPENAI_CREDENTIAL_PATH='/Users/taku/Library/Application Support/自動通訳くん/openai-api-key.bin' npx tsx scripts/e2e/commercial-keychain-startup.ts` | PASS。build後bootstrap/worker/mainは別chunk、direct worker exit 65/stdout 0、legacy blobがあってもwindow 1件を481 msで表示、login enabled、requested signed-out profileをsafeStorageに入るdecoy profileより優先、実行前後process 0 |
| false-green challenge | 旧`inlineDynamicImports` build + userData未束縛oracle | worker flagでfull mainが起動し、stale `fn-listener` 278本を検出・完全一致pathで終了。code splitとrequested/decoy profile oracle導入後は再現0 |
| native/package regression | `npm run build:native:required` / `npx vitest run tests/packaging.test.ts` | helper 10本materialize PASS / 22 tests PASS |
| edition builds | Personal build / `JIDO_EDITION=commercial npx electron-vite build` | 両方PASS。Personal edition manifestのCommercial module 0、Commercial worker marker 0 |
| full unit observation | `npm test -- --reporter=dot` | 1,756 passed / 12 failed。候補由来のhelper inventory 1件は修正後focused GREEN。残り11件はsandbox Unix socket/port制約とnested worktreeからのserver/drivers asset path不在に限定 |
| type/docs/hygiene | `npm run typecheck` / `npm run check:docs` / `git diff --check` | 全てPASS（docsは既知WARNのみ） |

## Candidate verdict / remaining admission

起動前の同期Keychain/safeStorage readはCommercial main threadから除去し、actual legacy blobが存在する状態でも
window bounded表示とlogin再試行経路を確認した。**本candidateのS4実装blockerは修正済み**。

残るclean Commercial100 build、Developer ID署名、notary、install、実配布はrelease ceremonyの責務であり、
本runでは実行していない。candidateの独立review後、新tupleを固定して実施する。
