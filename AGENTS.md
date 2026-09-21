# AGENTS.md — 自動通訳くん

`DOC_GOVERNANCE_VERSION: 2`

会議アプリに依存しないmacOS向け多言語会議アプリ(Electron)。
文字起こしと議事録を基本に、翻訳、逐次通訳、同時通訳を提供する。
会議音声はシステム出力タップで取得し、既定デバイスは通訳区間以外で変更しない。
現行で選択可能な言語はApple対応8言語（Core 12は履歴互換用）で、相手`auto`は移行互換だけに使う。
**設定した発話ショートカット=逐次通訳** / **Boost中のヘッダーswitch=同時通訳**([S60-8](docs/SPECS.md))。
処理モードは **端末内**(標準。STT=Apple SpeechAnalyzer限定。Whisperは将来対応+macOS内蔵AI)/ **Boost**(会議単位の明示有効化。API)。
Boostでも文字起こしは同じApple SpeechAnalyzerを使い、言語は引数で指定する。別エンジンへの縮退は行わない([R25](docs/REQUIREMENTS.md)、S61/S62)。
自分レーンのスピーカー回り込みはWebRTC AEC3で抑止する(S64)。
**会議の記録は macOS カレンダーの予定として残す**(停止のたびに暫定予定、履歴の「確定」で既存予定への紐付け or 新規予定。S73/S74)。
既存の予定は読むだけで書かない。カレンダー同期は派生物レーンで、会議・保存・履歴を止めない。有料境界=議事録スタジオ(S74-5、月額パワーアップ暫定)。
設計の正は [docs/design/MINUTES-STUDIO-2026-09-21.md](docs/design/MINUTES-STUDIO-2026-09-21.md)。

> この文書は**索引**です。規則と「いつ効くか」だけを置き、理由と適用箇所はリンク先にあります。
> ここを長くしないこと。詳細を足したくなったら PRINCIPLES.md か ANTIPATTERNS.md へ書く。

## 製品横断の文書規律

文書・仕様・境界契約を変更する前に、製品ルートの
[DOCS.md](../DOCS.md) と [DOC-STANDARDS.md](../DOC-STANDARDS.md) を読む。
engine内部の事実はengineが所有し、製品横断の事実をここへ複製しない。API・driver境界を
変える場合はrootの契約・互換性・traceabilityも同時更新する。変更後は
`npm run check:docs`（rootチェッカーへの入口）を実行する。

## 読む順

| # | 文書 | いつ読むか |
|---|---|---|
| 0 | [docs/HANDOVER.md](docs/HANDOVER.md) | **セッションを引き継いだら最初に**。現在地・次の主題・未解決の既知問題 |
| 1 | [docs/PRINCIPLES.md](docs/PRINCIPLES.md) | **実装前に必ず**。不変条件の完全形とモード×レーン表 |
| 2 | [docs/ANTIPATTERNS.md](docs/ANTIPATTERNS.md) | **詰まったら最初に**。症状インデックスから引く |
| 3 | [docs/SPECS.md](docs/SPECS.md) | 挙動を変えるとき。現行仕様⇔テスト対応表(先にここを更新) |
| 4 | [docs/REQUIREMENTS.md](docs/REQUIREMENTS.md) | engine要求と受け入れ検証。番号・件数の正も本文に置く |
| 5 | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | レイテンシ予算・モデル選定の根拠 |
| 6 | [製品リリース計画](../docs/operations/RELEASE-PLAN.md) | **商用リリースに必要な全部**。component固有のengine項目は同文書から参照 |

文書全体の役割分担は [docs/README.md](docs/README.md) を参照。

秘匿・外部相談・参考画像は [root安全索引](../confidential/README.md)だけを通常参照する。
ユーザーの対象限定承認なしにroot `confidential/`のpayloadを読込・要約・Git追加せず、engineへ実体を戻さない。

## 不変条件(違反すると実地事故になる)

**価値判断**(すべての設計判断に先行する)

- **CORE-6 顧客体験と性能が最優先(お金は後からついてくる)** — 性能と金銭損失回避が
  衝突したら性能に倒す。損失は有界なら受容し値付けで回収。fail-closedにしてよいのは
  上界の書けない流出だけ → [PRINCIPLES.md#core-6](docs/PRINCIPLES.md#core-6)

**UI/UX**

- **CORE-7 UIは利用者の仕事と状態空間を一つの正本から投影する**: 仕様を仮説として確認し、
  typed stateと単一presentation selectorを先に作る。文字を小さくして情報を詰めず、一画面一目的、
  一文一action、詳細は段階開示。全edition、幅、zoom、theme、keyboard、言語を実画面で検査する
  → [PRINCIPLES.md#core-7](docs/PRINCIPLES.md#core-7)

**作業原則**

- **CORE-0 修正はインスタンスでなくクラスに適用する** — 直したら「同じ性質を持つ他の箇所」を
  列挙し、全部直すか直さない理由を書く。実地事故5件すべてがこの様式
  → [PRINCIPLES.md#core-0](docs/PRINCIPLES.md#core-0)
- **CORE-0b 決定には前提を書く** — 「Yだから、Xにする」。Yが消えたらXを再検討する
  → [PRINCIPLES.md#core-0b](docs/PRINCIPLES.md#core-0b)

**システム**

- **CORE-1 レーンは互いをブロックしない** — 処理系を足す・エンジンを乗り換えるときは
  **必ず [PRINCIPLES.md#core-1](docs/PRINCIPLES.md#core-1) のモード×レーン表を更新する**
- **CORE-2 キャプチャ層は神聖** — キャプチャ〜STT投入で音声を破棄しない。破棄判定は意味層の
  純関数(`gateSttEvent`)だけ → [PRINCIPLES.md#core-2](docs/PRINCIPLES.md#core-2)
- **CORE-3 既定デバイスを変更しない** — タップ方式。通訳区間のみ既定入力→仮想マイク16ch、
  idleで必ず復元 → [PRINCIPLES.md#core-3](docs/PRINCIPLES.md#core-3)
- **CORE-4 音声はPCM16/16kHz mono。STT要求は `language` 必須**('auto'含む。省略するとen固定に
  なり幻覚訳が出る) → [PRINCIPLES.md#core-4](docs/PRINCIPLES.md#core-4)
- **CORE-5 特定言語ペアをハードコードしない(R23)** — 新機能のテストは非既定ペア(zh含む)を
  最低1件 → [PRINCIPLES.md#core-5](docs/PRINCIPLES.md#core-5)
- **CORE-8 実音声の不具合を証拠0で完了しない** — OWNER同意済みローカルコーパスを
  実経路で回帰し、配布buildは不在や不一致で停止する → [PRINCIPLES.md#core-8](docs/PRINCIPLES.md#core-8)

**コード規約**(事故にはならないが守る)

IPCチャンネルは `src/shared/ipc.ts` の定数のみ / APIキーは main プロセスのみ /
プロバイダは interface 越し / モデルID・閾値は `src/main/config.ts` に集約
→ [PRINCIPLES.md#コード規約](docs/PRINCIPLES.md#コード規約)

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
npm run check:docs   # 文書間リンクの健全性。文書を変えたら必須
npm run build        # プロダクションビルド
npm run test:e2e     # 仮想エージェントE2E(V1/V2/V5/V8/V11)。音声経路変更後は必須
npm run test:listen  # ローカルSTT結合スモーク(Electron不要)
npm run test:tap     # システム出力タップの実機スモーク
npm run test:corpus:synthetic # 公開CIでraw不要のreplay機構を検証(S63)
npm run gate:local-corpus # 必須環境変数7件を使うOWNER端末のrelease gate(S63)
npm run setup:models # whisperモデルの事前取得(任意。実行時はuserData/modelsへ自動DL=S32-5)
# edition別: build:personal / build:commercial / test:edition-parity / preflight:dist / export:personal-source(package.json参照)
```

## リポジトリ地図

```
src/main/            Electronメイン(パイプライン・設定・ホットキー・音声ルーティング)
  index.ts           composition root(200行。app lifecycle+3 runtimeのboot順序のみ=S65)
  runtime/           UiIpcRegistry(窓・hotkey・全IPC登録)/ BillingRuntime(Boost状態機械・relay・課金)/ AudioRuntime(listen/speak/tap/mic/AEC/言語runtime)/ compositionState(共有live binding)+ meeting runtime coordinator・utterance scope(S52/S61)
  listen.ts          相手ch+自分ch(me)の書き起こし→翻訳→議事録
  speak.ts           通訳状態機械(idle/recording/translating/speaking + live)
  audioPlan.ts       ルーティング計画の純関数 / audioSetup.ts が実行系
  audio/             ingest(CORE-2ロスレス取込)/ micFeed / acousticEcho(S64 AEC3)/ pcmPlayer
  kernel/            epoch registry・outcome
  language/          Language Settings V2(Core 12 preferences・capability)
  pipeline/stt/      SttProvider + OpenAI Realtime + Apple SpeechAnalyzer(S62)+ ch別whisper縮退 + scheduler
  pipeline/translate/ appleMt(lane別)/ openai / realtimeSpeech
  pipeline/simul/    liveエンジン境界 + SimulEngine(逐語コミット型)
  pipeline/          appleFm(llm-apple)/ llm.ts / tts / minutes / context / profile / diarize
  speak/             audioRoute(仮想マイクのトランザクション)+ consecutive / live
  personal/ commercial/ billing/  edition別adapter(BYOK / 認証・relay・購入)。Personal buildはcommercialを含まない
src/preload/         contextBridge(チャンネル検証付き)
src/renderer/        コクピットUI(React)。billing/commercial/language/personal/settingsの各surface。音声capture/playbackはmain所有
  onedari/           おねだり(S70)の製品側: 演出 Visuals.tsx と台帳の置き場・支払い事実・移行 host.ts。判定・文言・図鑑は独立ライブラリ onedari(/Users/taku/onedari、npm依存)
src/shared/          型・IPC定数・純ロジック(langs/micRouting/vad等)← テストの主対象
scripts/             Swiftヘルパー(audio-setup, audio-tap, audio-feed, stt-apple(S62), llm-apple 等)・native AEC helper・E2E・release
tests/               vitest。describe に仕様IDを書く
vendor/              whisper.cpp(arm64+Metal)・NinjaMic pkg(仮想マイク)・ビルド済みSwift/native helper
```

## この環境の罠

- Homebrewが**x86_64(Rosetta)**。ML系バイナリは vendor/ の arm64+Metal ビルドを使う
- Swiftヘルパーは mtime で自動リビルド(vendor/bin/ が古いと起動時に swiftc が走る)
- mainプロセスのフェーズ詰まりは全機能を巻き込む。遷移を足したら「戻れない経路」を必ず確認(R10)
- その他は [ANTIPATTERNS.md](docs/ANTIPATTERNS.md) の症状インデックスから引く

## 分業体制

Claude=PM(仕様・タスク分解・レビュー・E2E受け入れ・統合)/ Codex CLI=実装者。
**指示書には必ず含める**: 対象ファイル / 仕様ID / **関連CORE** / **関連AP** / 受け入れ条件。
