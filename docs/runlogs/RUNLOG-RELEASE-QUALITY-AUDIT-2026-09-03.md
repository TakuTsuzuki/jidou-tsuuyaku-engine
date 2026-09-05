---
id: engine/runlog-release-quality-audit-2026-09-03
type: review
status: active
tags: [release, ui, ux, audio, packaging]
updated: 2026-09-03
---

# Commercial / Personal リリース品質収束監査

> **統合注記(2026-09-05)**: 本runlogは`codex/release-quality-audit`(bcd0410+43f1a2d)時点の証跡である。
> 本文の「S62」(スピーカー回り込みAEC)は現行SPECSでは **S64**、同AP「AP-63」は **AP-66** に相当する
> (現行S62はApple SpeechAnalyzer端末内STT)。AEC実装本体はmasterへ別経路で着地済みで、本PRが載せたのは
> 本runlog、`scripts/experiments/cross-lane-wav-correlation.ts`、PRINCIPLES CORE-2のcapture conditioning注記、
> `tests/debugServer.test.ts`の`/state` acousticEcho件数testだけ。
> 最新のAEC実地記録は[RUNLOG-SPEAKER-ECHO-RECOVERY-2026-09-05](RUNLOG-SPEAKER-ECHO-RECOVERY-2026-09-05.md)。

> **役割**: 「バグがない」という絶対保証ではなく、初期配布で顧客損失を生む既知のBlocker / Majorを
> exact source・実パッケージ・実画面の同一対象で0へ収束させ、未証明事項を明示して出荷可否を決める。
> **更新条件**: 監査対象、finding、修正ラウンド、実行証拠、最終判定が変わったとき。

## AuditPlan

- Mode: release。初期Commercial配布と友人向けPersonal配布のclient品質を判定する。
- Round limit: 最大2修正ラウンド。Blocker / Majorだけを修正し、一般的な機能追加へ拡張しない。
- K0 subject:
  - engine source `5da37fa8ebf217a1c6d92bed13cb4a8666d4d856`
    (tree `9c212a26c25780bfd149c227188f0c6b9784a45c`) から開始する。
  - drivers source `e476912a652f9a945bcc0097157a7c6fd1fcc8ee` はread-only境界とする。
  - product root / serverのdirty差分は本監査の修正対象にせず、exact release tuple確定前の不確実性として扱う。
  - 既存の`dist`および`/Applications` artifactはsource provenanceを再検証するまで合格証拠に数えない。
- Scope: Finder起動、window / hotkey / caption rail、認証前後、言語変更、音声capture / STT / translation、
  speaker回り込み、session終了、crash観測、Personal / Commercial分離、packaging、署名境界、UI visual / keyboard / accessibility。
- Out of scope: 新機能、production deploy、実決済、料金変更、法務改定、serverのdirty差分修正。
- Critical entrypoint-to-effect:
  1. Finder / Dock / hotkey → main process → window表示またはcaption表示 → session single-flight。
  2. system audio / microphone → PCM → STT → lane判定 → translation → transcript / caption。
  3. language selector → persisted pair → active runtime transition → exact STT hints / translation direction。
  4. Commercial login / entitlement → truthful UI → browser PKCE → usage / session gate。
  5. build input → edition isolation → packaged resources / native helpers → signature-preserving launch。
- Critical losses: 起動不能・無画面・クラッシュ、無音/断片文字起こし、speaker音の自分発話誤採用、
  言語変更の副作用、二重session / 二重消費、未認証でcloud利用可に見える表示、顧客データ混入、
  stale artifact配布、操作不能・読めない・崩れたUI。
- Hard gates:
  - sourceとartifact provenance一致。Personal / Commercial混入0。
  - Blocker / Major 0。実行不能なcritical journeyやfalse-green oracle 0。
  - packaged Finder-like起動、main / caption、認証前truth、音声主要導線、終了導線が有界時間で成立。
  - dark / light、主要幅、loading / empty / error / active、keyboard / accessible nameの代表状態を実画像・実DOMで確認。
  - source testだけでなく、packaged bytes / native helper / signature境界を確認。
- Evidence: 16-axis horizontal screen、K2機構追跡、K4 delta、K5 mutation / failure injection、
  M1 UI state matrix、M2 complete path、M4 artifact identity、M5 lifecycle、M6 stale / temporal ordering。
- K6: 同一laneでfixtureを作った実装者判定だけを独立証拠にしない。既存の固定commit独立監査を再利用できる
  箇所はexact identityで束縛し、新規統合差分は機械的mutationと実artifact oracleで反証する。

## Findings

- **[S4 / Major] installed artifactはcurrent sourceでない**: `/Applications/自動通訳くん.app`の
  `app.asar`は2026-09-01 17:23で、current source(2026-09-03)より古く、`codesign --verify
  --deep --strict`も失敗した。current sourceの出荷証拠には数えない。current clean packageを
  作成し直すまでartifact判定はNO-SHIP。
- **[S4 / Major] speaker回り込みをmeへ重複採用**: 実Personal+YouTubeでremoteとほぼ同じ発話が
  `自分`にも表示された。明示録音49.25秒のremote/mic WAVを本文非表示で比較したところ、
  voiced windowのPCM相関はmax `0.2179358` / p95 `0.1337008`で、S58の後段閾値`0.75`に
  一度も届かなかった。室内反射後の音をdigital同一signal用filterだけでは除去できない。
- **無発言での再現証拠**: OWNERが発話しないと明示した179.05秒を明示録音し、remote final `16`、
  me final `7`、me remove `0`を確認した。remote/micはともに16kHz mono・同一長で、voiced window
  `176`件の相関はmax `0.3362134` / p95 `0.2532544` / median `0.0898055`、`0.55`以上は0件。
  したがって7件は真正な自分発話ではなく、現行の`PCM相関>=0.75 AND 文字列包含`では必ず漏れる。
- **根因**: 旧`audio-feed`はlow-level VoiceProcessingIOを入力専用
  `BuiltInMicrophoneDevice`へCurrentDevice指定しoutput IOを無効化したため、実機で
  `AudioUnitInitialize -10875` / PCM 0。rawへ縮退し、音響AECが実際には働いていなかった。
- **不採用実装(S62-a)**: 通常Listenのmic captureを`AVAudioEngine` default input/output pairへ移し、
  voice processing既定ON・AGC OFFにした案は、helperの連続PCM化までは成功した。しかしOWNER無発言・
  YouTube再生中の118秒を単独取得してlocalhost Whisperへ渡すと、47語/302文字の英語を認識した
  （音声SHA `ae6a9239…f7ed8fa`、本文は保存・表示しない）。別アプリが再生するsystem audioを
  このengineのfar-end参照にできておらず、回り込み除去としてはRED。実装を採用・出荷証拠にしない。
- **修正(S62-b)**: productが取得済みのsystem audio PCMをfar-end参照、mic PCMをnear-endとして
  `webrtc-audio-processing=2.1.0` AEC3へ16kHz mono / 50msで投入する。raw録音はAEC上流、
  processed sampleはListen/me VAD・Journal・STTだけへ渡す。実機再検査で旧mainがSTT用6倍gainを
  AEC前のmicだけへ適用し、未増幅system参照とのscaleを壊していたため、生mic→AEC→6倍gainへ訂正した。
  `listenMicSignal.ts`を分岐SSOTにし、remote STT / Speak / liveは変更しない。
  1 mic frameはprocessedまたは200ms後raw fallbackのexact 1回。helperの起動無応答・stall・crash・
  不正protocolはcaptureを止めず、TERM→KILL→世代付き再起動へ収束する。
- **実音声replay**: 旧WAVは旧製品がSTT 6倍gain後に保存したbytesであるため、captured SHAを保ったまま
  manifest由来`micCaptureGain=6`をAEC前に逆変換し、現製品と同じAEC→6倍gainで判定した。
  無発話+YouTube 179.05秒は`3581/3581` frame、raw fallback 0、me発話窓`0`。
  YouTube+真正発話38.35秒は`767/767` frame、raw fallback 0、me発話窓`3`を保持した。
  いずれも音声本文・processed PCMを出力/保存せず、raw PCM SHAと件数だけを出力した。
- **並行実機probeは非採用**: 旧Personalを継続稼働させたまま候補を並行起動すると、候補のsystem tapは
  連続frameを返すがRMS 0となり、far-end参照を持たなかった。この条件ではAEC/NSが生mic平均RMS
  `251`を処理後`9`へ下げ、観測時点`877/877` processed・fallback 0・invalid 0だったが、その後も
  YouTube由来me finalが発生した。複数tap競合下のprobeをrelease合格証拠に数えず、単一app実機V16を残す。
- **配布境界**: Rust source/Cargo.lock/BSD-3 license/prebuilt arm64 binaryを追跡し、prebuilt binary SHA
  `08570ad05c9b4c81e51dfccf694d9f128c4cdce21408648d6272e298973312db`へ固定した。
  通常buildはnetwork/Meson不要。署名前checkerがsource/lock/license/prebuilt/実配置bytes/marker/minOSを
  再照合し、artifact factoryの全Mach-O署名対象へ既存規則で含める。WebRTC / PFFFT /
  RNNoise等の第三者通知もSHA
  `5876c9a9db96ed4800a2af0107b022a875e875bed63bace80cf19b93d138a81d`へ固定し、
  `Contents/Resources/licenses/audio-aec-third-party-notices.txt`へ同梱する。欠落と1 byte改変は
  `check-required-native-helpers.mjs`が拒否する。
  独立監査の指摘後、Abseil source/patchをtracked cacheへ固定し、clean offline rebuildを2回行って
  binary SHAが同一であることを確認した。Mach-Oにはsource SHA
  `e8bc42fbd452b26755fcd2a9aae28c2065d5539fc0d0c339bc117736f70a572f`を埋込み、toolchain/input/output
  receipt SHA `bc75b5bfb88de3b6f5cba2d9f2764ffcdeaaeb28e18e08d3ad73c81011c6d9a6`へ束縛した。

## Round log

- Round 0: K0を開始。engine worktreeはclean。product root / serverは別作業のdirty差分を含むため保全。
  installed/current preview artifactのprovenance不一致とspeaker回り込みを実機で再現。
- Round 1: S62の最小修正を実装。`acousticEcho.test.ts` 7件、`listenMicSignal.test.ts` 2件、
  実音声replay 2件、native helper materialize、focused 6 files / 55 tests、typecheckはPASS。旧WAVのgain lineageと
  本体のpre-AEC gainを訂正し、false-green/false-redを除去した。actual single-app packaged V16と独立監査は未実行。
- Personal actual packageをclean buildし、deep/strict署名、AEC helper executable、BSD-3本体と
  第三者通知のexact SHA同梱を確認した。Personalは既存方針どおりad-hoc Hardened Runtime。
- full suiteは199 files / 1827 tests PASS、12 tests RED。REDは隔離worktreeの兄弟server/drivers/
  NinjaMic asset不在、sandboxのUnix socket、既存fixed port競合に限定した。一度検出した
  spec test-column欠落は修正後のfocused testでPASS。root docs checkerは別作業中のS61 Settings正本と
  provider calibration証拠が当該隔離worktreeに無いため5件REDであり、S62の文書衝突ではない。
- Round 2: 独立監査のMajor 2件だけを補正。capture ownerのsample-clockを導入し、同一stdout burstを
  50msごとの別frameへ展開、far-end 1対1消費、25ms zero-fill、250ms stall/relaunch discontinuity、
  helper内AEC processor resetを実装した。source自己申告manifestを廃し、source SHA埋込Mach-Oとclean
  offline build receiptへ置換した。focused 11 files / 129 tests、typecheck、native checker、Personal clean
  package / deep strict / helper self-test / 3 license同梱はPASS。保存WAV再実行も3581/3581で誤me窓0、
  767/767で真正me窓3を保持した。full suiteは201 files / 1837 tests PASS、11 tests RED。REDは従来と同じ
  Unix socket sandbox、隔離worktreeのserver/drivers/NinjaMic不在、fixed port実行環境に限定した。

## 最終判定

- 未判定。現時点で「バグがない」「artifactを出荷可能」とは表明しない。
