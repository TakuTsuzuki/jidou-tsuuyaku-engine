# AGENTS.md — 自動通訳くん

`DOC_GOVERNANCE_VERSION: 2`

会議アプリに依存しないmacOS向け多言語会議アプリ(Electron)。
この文書は作業規則と参照先の入口。挙動は [SPECS.md](docs/SPECS.md)、
言語・処理経路は [PRINCIPLES CORE-1](docs/PRINCIPLES.md#core-1) を正とする。
仕様値や現在地をここへ複製しない。
会議記録のカレンダー連携と議事録スタジオ(S73/S74)の正は [design/MINUTES-STUDIO](docs/design/MINUTES-STUDIO-2026-09-21.md)。

## 製品横断の文書規律

文書・仕様・境界契約を変更する前に、製品ルートの
[DOCS.md](../DOCS.md) と [DOC-STANDARDS.md](../DOC-STANDARDS.md) を読む。
engine内部の事実はengineが所有し、製品横断の事実をここへ複製しない。API・driver境界を
変える場合はrootの契約・互換性・traceabilityも同時更新する。変更後は
`npm run check:docs`（rootチェッカーへの入口）を実行する。

## 読む順

| # | 文書 | いつ読むか |
|---|---|---|
| 0 | [docs/HANDOVER.md](docs/HANDOVER.md) | **セッション引き継ぎ時**。先頭の現在地・未取得gateを読む。後半の履歴は必要時のみ |
| 1 | [docs/PRINCIPLES.md](docs/PRINCIPLES.md) | **実装前に必ず**。不変条件の完全形とモード×レーン表 |
| 2 | [docs/ANTIPATTERNS.md](docs/ANTIPATTERNS.md) | **詰まったら最初に**。症状インデックスから引く |
| 3 | [docs/SPECS.md](docs/SPECS.md) | 挙動を変えるとき。現行仕様⇔テスト対応表(先にここを更新) |
| 4 | [docs/REQUIREMENTS.md](docs/REQUIREMENTS.md) | engine要求と受け入れ検証。番号・件数の正も本文に置く |
| 5 | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | レイテンシ予算・モデル選定の根拠 |
| 6 | [製品リリース計画](../docs/operations/RELEASE-PLAN.md) | **商用リリースに必要な全部**。component固有のengine項目は同文書から参照 |

文書全体の役割分担は [docs/README.md](docs/README.md) を参照。

秘匿・外部相談・参考画像は [root安全索引](../confidential/README.md)だけを通常参照する。
ユーザーの対象限定承認なしにroot `confidential/`のpayloadを読込・要約・Git追加せず、engineへ実体を戻さない。

## 不変条件とコード規約

設計・実装前に [PRINCIPLES.md](docs/PRINCIPLES.md) の該当COREとコード規約を読む。
音声経路はCORE-1〜5/8、UIはCORE-7、性能と損失の判断はCORE-6が入口。
事故調査は [ANTIPATTERNS.md](docs/ANTIPATTERNS.md) の症状索引から辿る。

## 完了の定義

1. `npm test` と `npm run typecheck` が通る(新挙動はテストを**先に**書く=TDD)
2. 音声経路に触れた変更は、ユニットテストだけで「直った」と主張しない。
   E2E([REQUIREMENTS §V](docs/REQUIREMENTS.md))を通すか、通せない理由と実機確認手順を明示する
3. 挙動変更は [SPECS.md](docs/SPECS.md) を同時更新。原則に触れたら
   [PRINCIPLES.md](docs/PRINCIPLES.md) も。**事故を直したら
   [ANTIPATTERNS.md](docs/ANTIPATTERNS.md) に1件足す**

## コマンド

```bash
npm run dev          # 開発起動(electron-vite)。mainプロセス変更は再起動が必要
npm test             # vitest(純ロジック)。コミット前必須
npm run typecheck    # tsc --noEmit。コミット前必須
npm run check:docs   # 文書間リンクの健全性+料金投影の照合(check:pricing)。文書を変えたら必須
npm run build        # プロダクションビルド
npm run test:e2e     # 仮想エージェントE2E(V1/V2/V5/V8/V11)。音声経路変更後は必須
npm run test:listen  # ローカルSTT結合スモーク(Electron不要)
npm run test:tap     # システム出力タップの実機スモーク
npm run test:corpus:synthetic # 公開CIでraw不要のreplay機構を検証(S63)
npm run gate:local-corpus # 必須環境変数7件を使うOWNER端末のrelease gate(S63)
npm run setup:models # 話者分離モデルの取得(S10。Whisperモデルは取得しない=S32-5)
# edition別: build:personal / build:commercial / test:edition-parity / preflight:dist / export:personal-source(package.json参照)
```

## リポジトリ地図

```
src/main/            Electronメイン(パイプライン・設定・ホットキー・音声ルーティング)
  index.ts           composition root(app lifecycleとruntimeのboot順序=S65)
  runtime/           UiIpcRegistry(窓・hotkey・全IPC登録)/ BillingRuntime(Boost状態機械・relay・課金)/ AudioRuntime(listen/speak/tap/mic/AEC/言語runtime)/ compositionState(共有live binding)+ meeting runtime coordinator・utterance scope(S52/S61)
  listen.ts          相手ch+自分ch(me)の書き起こし→翻訳→議事録
  speak.ts           通訳状態機械(idle/recording/translating/speaking + live)
  audioPlan.ts       ルーティング計画の純関数 / audioSetup.ts が実行系
  audio/             ingest(CORE-2ロスレス取込)/ micFeed / acousticEcho(S64 AEC3)/ pcmPlayer
  kernel/            epoch registry・outcome
  language/          言語preferences・capability(現行選択制約はCORE-1)
  pipeline/stt/      STT providerとscheduler(現行経路はCORE-1/S62/S69-2)
  pipeline/translate/ appleMt(lane別)/ openai / realtimeSpeech
  pipeline/simul/    liveエンジン境界 + SimulEngine(逐語コミット型)
  pipeline/          appleFm(llm-apple)/ llm.ts / tts / minutes / context / profile / diarize
  audioRoute/        既定入力経路の調停器(仮想マイクの一時切替と復元=S6-8/S33-3)
  speak/             consecutive / live / playback(通訳音声の再生)
  personal/ commercial/ billing/  edition別adapter(BYOK / 認証・relay・購入)。Personal buildはcommercialを含まない
src/preload/         contextBridge(チャンネル検証付き)
src/renderer/        コクピットUI(React)。billing/commercial/language/personal/settingsの各surface。音声capture/playbackはmain所有
  onedari/           おねだり(S70)の製品側: 演出 Visuals.tsx と台帳の置き場・支払い事実・移行 host.ts。判定・文言・図鑑は独立ライブラリ onedari(/Users/taku/onedari、npm依存)
src/shared/          型・IPC定数・純ロジック(langs/micRouting/vad等)← テストの主対象
scripts/             Swiftヘルパー(audio-setup, audio-tap, audio-feed, stt-apple(S62), llm-apple 等)・native AEC helper・E2E・release
tests/               vitest。describe に仕様IDを書く
vendor/              NinjaMic pkg(仮想マイク)・ビルド済みSwift/native helper。whisper.cppは将来対応で製品未使用
experimental/whisper/ Whisper実装(将来対応。製品の実行経路外=S32-5/S62-1)
```

## この環境の罠

- Homebrewが**x86_64(Rosetta)**。ML系バイナリは vendor/ の arm64+Metal ビルドを使う
- Swiftヘルパーは mtime で自動リビルド(vendor/bin/ が古いと起動時に swiftc が走る)
- mainプロセスのフェーズ詰まりは全機能を巻き込む。遷移を足したら「戻れない経路」を必ず確認(R10)
- その他は [ANTIPATTERNS.md](docs/ANTIPATTERNS.md) の症状インデックスから引く

## 共同作業

担当者が調査・実装・確認・統合まで責任を持ち、モデル名で役割を固定しない。
委譲時は対象ファイル・仕様ID・関連CORE/AP・受入条件を共有する。
並行作業のworktreeは当該repo内 `.worktrees/<topic>` に作る。`../` は使わない。
既存dirtyを確認し、他人の差分へstash/reset/checkoutをしない。addはファイルを明示する。
E2E実行中の同じツリーを編集しない。必要ならworktreeへ隔離する。
仕様IDはSPECSと未統合branch、タスクIDはbriefsとTASKSの両方で衝突を確認する。
