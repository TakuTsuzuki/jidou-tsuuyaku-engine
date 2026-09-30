---
id: engine/pm-handover-2026-09-30
type: handover
status: active
tags: [audio, consecutive, simul, e2e, release, language]
updated: 2026-09-30
---
# 自動通訳くん PM 引き継ぎ(2026-09-30)

役割: 前任の PM(コア機能監査の担当)から次の PM への引き継ぎ。現在地・検証の状態・決めたこと・残る項目・並行作業・環境の罠をまとめる。
更新条件: 次の PM が引き継ぎを受けたら、この文書は凍結し、以後の再開点は [HANDOVER](../HANDOVER.md) と [Release Plan](../../../docs/operations/RELEASE-PLAN.md) に置く。
作業規則は [engine AGENTS](../../AGENTS.md)、挙動の正は [SPECS](../SPECS.md)、事故の型は [ANTIPATTERNS](../ANTIPATTERNS.md)、監査の詳細は [コア機能の全体監査](CORE-AUDIT-2026-09-24.md) ⑤ を正とする。
リポジトリ: [TakuTsuzuki/jidou-tsuuyaku-engine](https://github.com/TakuTsuzuki/jidou-tsuuyaku-engine)。

## 1. 現在地

- engine の master は [`d14e11f`](https://github.com/TakuTsuzuki/jidou-tsuuyaku-engine/commit/d14e11f)(この文書のコミットを除く)で、origin と同じ(push 済み)。製品ルートの master は `4c3057b`(言語の全組の契約)で、origin より1件先行(未 push)。
- master に入っている主な変更(9/29〜30):
  - **コア機能監査の修正**(統合 [`f6e0ab2`](https://github.com/TakuTsuzuki/jidou-tsuuyaku-engine/commit/f6e0ab2)): S-A1(経路を準備できない逐次通訳は断る)、L8(字幕は確定の到着順)、D-3(言語の組の導き方を1つに)、N4(議事録の話者名)、D-8/D-7(言語の判定・文末判定の単一化)、L-A7(停止後の音声の混入。Astra の指摘の残り経路 [`fbe3a1d`](https://github.com/TakuTsuzuki/jidou-tsuuyaku-engine/commit/fbe3a1d) を含む)、N5(待機中の ps)、N2/N3(試験)、S9-2a(E2E の言語の組を本番と同じ設定で保存 [`393c435`](https://github.com/TakuTsuzuki/jidou-tsuuyaku-engine/commit/393c435))、[AP-133](../ANTIPATTERNS.md#ap-133)(成立後に止まった同時通訳の理由の取り違え [`b390c94`](https://github.com/TakuTsuzuki/jidou-tsuuyaku-engine/commit/b390c94))。
  - **同時通訳の実機修正**(導入担当のセッション、[`6abe2c4`](https://github.com/TakuTsuzuki/jidou-tsuuyaku-engine/commit/6abe2c4) まで): AP-134(既定入力の切替で再生エンジンが止まる件の再開処理 [`cf60cc3`](https://github.com/TakuTsuzuki/jidou-tsuuyaku-engine/commit/cf60cc3))、入力の奪取への再適用を上限なし+間隔拡大(owner 裁定)、S9-2b(画面と同じ入口のデバッグ API。[debugServer.ts](../../src/main/debugServer.ts) の `/ui/meeting-start`・`/ui/meeting-stop`・`/ui/processing-mode`・`/ui/simultaneous`)。
  - **言語の全132組**([SPECS](../SPECS.md) S11-15、[`d14e11f`](https://github.com/TakuTsuzuki/jidou-tsuuyaku-engine/commit/d14e11f)): 組の表を英語との22組から、製品12言語の順序付き全組へ。組の検定は組ごとから言語ごとへ(owner 指示 2026-09-30「Apple SpeechAnalyzer 対応言語は全組を提供」)。正本は製品ルートの [generate-language-catalog.mjs](../../../scripts/generate-language-catalog.mjs) と [language-capabilities.json](../../../docs/contracts/language-capabilities.json)、方針は [LANGUAGE-SETTINGS-V2](../../../docs/product/LANGUAGE-SETTINGS-V2.md)。英語を含まない組は実測しておらず、証跡 ID で区別している。
  - **議事録・カレンダー**([`81b79fc`](https://github.com/TakuTsuzuki/jidou-tsuuyaku-engine/commit/81b79fc)): [AP-131](../ANTIPATTERNS.md#ap-131)/S5-4(議事録の LLM に予定名・議題を渡さない)、[AP-132](../ANTIPATTERNS.md#ap-132)/S78(予定は利用者が選んだ自分のカレンダーからだけ読む)。
- 導入(/Applications の Personal)は、導入担当の報告で [`6abe2c4`](https://github.com/TakuTsuzuki/jidou-tsuuyaku-engine/commit/6abe2c4) を導入済み(`--status` OK)。言語の全組([`d14e11f`](https://github.com/TakuTsuzuki/jidou-tsuuyaku-engine/commit/d14e11f))は、報告の時点では未導入。

## 2. 検証の状態

数値と実行条件の詳細は [実行記録](../runlogs/RUNLOG-TYPECHECK-TESTS-2026-09-24.md) の末尾を正とする。

| 検証 | 結果 | 版・条件 |
|---|---|---|
| 単体 `npx vitest run` | 3774 pass。負荷下(負荷平均35)の5秒の時間切れ3件は、`--testTimeout=60000` の単独実行で通過 | 統合時 [`f6e0ab2`](https://github.com/TakuTsuzuki/jidou-tsuuyaku-engine/commit/f6e0ab2)。`d14e11f` 以降は前任の PM では未実行 |
| `npm run typecheck` / `npm run check:docs` | 0件 / OK | 同上。言語の全組の後、製品ルートの `generate-language-catalog.mjs --check` と契約試験 23/23 も通過 |
| `npm run test:e2e:local`(V1/V2/V5/V8/V11/V13、[run.ts](../../scripts/e2e/run.ts)) | すべて ✅(V11 の流量は dropped=0、V13 の表示違反0) | 監査の branch。V8 はローカルでの開始拒否だけを見る |
| `npm run test:e2e:seq`(V3 逐次、[consecutive.ts](../../scripts/e2e/consecutive.ts)) | ja→en・en→ja・zh→en すべて ✅(仮想マイクの実信号、idle 復帰) | 同上 |
| `npm run test:e2e:mic`(V9 実マイク、[mic-real.ts](../../scripts/e2e/mic-real.ts)) | ✅(音量 0.05) | 同上 |
| `npm run test:e2e:simul-guard`(実画面、[simultaneous-guard.ts](../../scripts/e2e/simultaneous-guard.ts)) | 手順1〜3 ✅。手順4の注釈は [AP-133](../ANTIPATTERNS.md#ap-133) の修正後の文 | 同上 |
| `npm run test:e2e`(cloud、[run.ts](../../scripts/e2e/run.ts)) | V8 だけ ❌(`processing=local/ready`)。ほかは ✅ | 原因は §4 の1 |
| 同時通訳の実機の到達(ja→en、入力の奪取7回) | 相手側に英語が届く(導入担当の報告) | `fix/simul-stable` |
| `npm run test:e2e:start-real`([start-button-real.ts](../../scripts/e2e/start-button-real.ts)) | 未実施 | スピーカー再生と部屋の実マイク録音を伴う |

## 3. 決めたこと(owner へは「こう決めた、違えば戻す」で報告済み)

- S-A1: 経路を準備できない逐次通訳は断る(同時通訳と同じ)。
- D-6: Personal の議事録の cloud model は Terra のまま。
- R28-3: カレンダー連携は既定 ON(owner の 9/23 裁定に要求を合わせた)。
- S70-1: 支払った人へのおねだりは3〜7日を正とする。製品ルートの料金方針の `payersWeekly` は古い宣言。
- L12(R27-5): 自分側の回り込み0件は最終状態の件数。
- 発売(Personal ローカル版)に必須の約束を7つに絞り、それぞれに実機の関門を1本置く(PM 決定、owner の追認待ち):

| # | 約束 | 関門 | 状態 |
|---|---|---|---|
| 1 | 相手の発話が欠けずに原文+訳の字幕になる | `test:e2e:local`(V1/V11/V13、[run.ts](../../scripts/e2e/run.ts)) | 緑 |
| 2 | 逐次通訳の訳音声が仮想マイクに実信号で出て、idle に戻る | `test:e2e:seq`(V3、[consecutive.ts](../../scripts/e2e/consecutive.ts)) | 緑 |
| 3 | 同時通訳の訳音声が相手に届き、生声は届かない。既定入力を奪われても戻って続く | 同時通訳の到達試験(導入担当が作成中)と、S9-2b 経由の cloud V8 | 未成立。最優先 |
| 4 | どの終わり方でも既定入力が元へ戻る([CORE-3](../PRINCIPLES.md#core-3)) | 2と3の関門の中で、前後の既定入力を照合する | 2は緑、3は未成立 |
| 5 | 会議を止めると文字起こし・議事録が保存され、話していないことを書かない | `test:e2e:start-real`([start-button-real.ts](../../scripts/e2e/start-button-real.ts))と単体の [minutesGroundedInSpeech](../../tests/minutesGroundedInSpeech.test.ts) | start-real 未実施 |
| 6 | 小さい声も実マイクから取り込める | `test:e2e:mic`(V9、[mic-real.ts](../../scripts/e2e/mic-real.ts)) | 緑 |
| 7 | 選べる言語どうしのすべての組で、聞く・逐次・同時通訳を開始できる(組の表を実際の能力より狭くしない) | 製品ルートの契約試験(全組に3モードの経路がある)と、V3 の英語を含まない組(zh→ja) | 契約試験は緑、V3 の zh→ja は未追加 |

- 上の7つに入らないものは発売後に回す(例: カレンダー連携の磨き込み、おねだり、Commercial と課金、UI の追加言語の品質)。
- 導入の関門: [install-personal.sh](../../scripts/install-personal.sh) は、HEAD の commit に1〜7の関門が通った記録(`scripts/e2e/reports/` に機械が書く、commit SHA 入りの JSON)が無ければ導入を拒否する(導入担当の提案を PM が承認。未実装)。

## 4. 残る項目(優先順)

1. **cloud の V8 を成立させる**: [run.ts](../../scripts/e2e/run.ts) の V8 は `/speak/live` を直接呼ぶ。S61 以降、Boost は会議開始の事実から調停されるので、この呼び方では処理が端末内のままになり、S30-6 で断られる(9/17 の Boost 再設計以降、master でも通らない状態)。[debugServer.ts](../../src/main/debugServer.ts) の `/ui/*`(S9-2b)へ移せば成立する見込み(導入担当が予定)。
2. **約束3の関門と導入の関門**: 同時通訳の到達試験(仮想マイクを別プロセスで録音して文字起こし、入力の奪取を注入して復帰と継続を確認、ON/OFF を複数周)と、[install-personal.sh](../../scripts/install-personal.sh) の関門の記録の検査(導入担当)。
3. **Release Plan に約束1〜7と関門を書く**: 製品ルートの [Release Plan](../../../docs/operations/RELEASE-PLAN.md) にまだ無い(導入担当がデモの後に書くと言っている)。
4. **文書**: S9-2b の [SPECS](../SPECS.md) 行と AP-134 の [ANTIPATTERNS](../ANTIPATTERNS.md) 項(導入担当)。
5. **V3 に英語を含まない組を戻す**: [consecutive.ts](../../scripts/e2e/consecutive.ts) の組に zh→ja を4組目として足す(約束7の実機の関門)。
6. **S63 コーパス検査**: 負荷による clock_skew で RED になる。判定を記録だけにする作業が `fix/corpus-timing-record-only` で進行中。
7. **`test:e2e:start-real`**([start-button-real.ts](../../scripts/e2e/start-button-real.ts)): owner が居るときに回す。
8. **N1(P2、未実測)**: Voice Processing IO を使う会議アプリ(Safari/WebKit の Meet・Teams Web、FaceTime)で、読み取りデバイスが見えない可能性。FaceTime の通話中に `vendor/bin/audio-setup capture-readers` を実行して確かめる(手順は [監査⑤](CORE-AUDIT-2026-09-24.md) の残す項目)。
9. **先送り(理由は [監査⑤](CORE-AUDIT-2026-09-24.md))**: relay の Listen 用 STT と `boostSttLanes` の cloud 分岐(A2)、旧購入フロー(E-3)、main→renderer の課金型(L-1)、S-A7、`ListenLang` の `auto`、Cartesia TTS(E-4、owner 判断)、通話検知の常駐 helper 化、D-1・D-11・D-12・G-*・P-*。
10. **製品ルートの master の push**: `4c3057b`(言語の全組の契約)が未 push。

## 5. 並行して動いているセッションと branch

| セッション / branch | 担当 | 状態 |
|---|---|---|
| 「ローカル版を最新に更新」/ `fix/simul-stable`・`fix/simul-pairs` | 同時通訳の実機修正、言語の全組、導入 | どちらも master に入っている([`d14e11f`](https://github.com/TakuTsuzuki/jidou-tsuuyaku-engine/commit/d14e11f))。V8 の移行・到達試験・導入の関門・文書が続き |
| 「ビルド検査の時刻ずれ判定を撤廃する」/ `fix/corpus-timing-record-only` | S63 の clock_skew | 進行中 |
| `audit/thorough-2026-09-29`・`fix/new-note-boundary`・`fix/simul-drift-reassert`・`codex/speaking-assist-prototype` | 不明(古い) | 消す前に持ち主と master への取り込みを確かめる |

## 6. 環境の罠

- **開発版と導入版は userData を共有する**(`~/Library/Application Support/自動通訳くん`)。E2E は必ず使い捨ての userData(`--user-data-dir`)で起動する。[run.ts](../../scripts/e2e/run.ts)([lib/dev-app.ts](../../scripts/e2e/lib/dev-app.ts))・[consecutive.ts](../../scripts/e2e/consecutive.ts)・[mic-real.ts](../../scripts/e2e/mic-real.ts) は隔離済み([`393c435`](https://github.com/TakuTsuzuki/jidou-tsuuyaku-engine/commit/393c435))。ほかの E2E スクリプトは未点検。9/29 に隔離前の V3 が言語設定と会議3件を書き換えた(復旧済み)。いまの言語設定は、導入担当が 自分=ja/相手=en(revision 34)にしている。
- **作業ツリーには `.env` が無い**。cloud の E2E は `cd <worktree> && set -a && . /Users/taku/自動通訳くん/engine/.env && set +a && npm run test:e2e` で回す。`.env` の API キーは 9/30 に導入担当が更新した。
- **負荷が高いと時間依存の単体試験が5秒で落ちる**(acousticEcho・streamingSession・uiCopyCoverage など)。`--testTimeout=60000` の単独実行で確かめる。packaging の P-09・P23 は作業ツリーでだけ落ちる(配布物の一部が無い)。
- **push 前の検査(gitleaks)は、全 branch の履歴を走査する**。untracked の試験出力を入れた一時 branch を作ると、そこに引っかかって push が止まる。
- **Astra(独立の検証)**: CLIProxyAPI(`localhost:8317`)が動いている状態で、`codex exec -m gpt-6-astra -c model_reasoning_effort=high -c model_provider=cliproxy --sandbox read-only -C <dir> -o <out.md> "<prompt>" < /dev/null` を実行する。stdin を閉じないと止まる。
- **worktree の文書検査**: [check-docs.mjs](../../scripts/check-docs.mjs) は、worktree から製品ルートを合成して検査する([`6a2a1aa`](https://github.com/TakuTsuzuki/jidou-tsuuyaku-engine/commit/6a2a1aa))。

## 7. 主な文書

- [コア機能の全体監査](CORE-AUDIT-2026-09-24.md): ①〜④が 9/24 の監査、⑤が 9/29〜30 の仕上げ(Astra の独立検証を含む)。
- [実行記録](../runlogs/RUNLOG-TYPECHECK-TESTS-2026-09-24.md): 全体の検証の数値と実機 E2E の結果。
- [HANDOVER](../HANDOVER.md): engine の未完の gate。
- [SPECS](../SPECS.md) の S9-2a・S11-15・S66-10(AP-133)・S6-9(L-A7)、[ANTIPATTERNS](../ANTIPATTERNS.md) の [AP-131](../ANTIPATTERNS.md#ap-131)・[AP-132](../ANTIPATTERNS.md#ap-132)・[AP-133](../ANTIPATTERNS.md#ap-133)。
- 製品ルート: [Release Plan](../../../docs/operations/RELEASE-PLAN.md)、[LANGUAGE-SETTINGS-V2](../../../docs/product/LANGUAGE-SETTINGS-V2.md)。
