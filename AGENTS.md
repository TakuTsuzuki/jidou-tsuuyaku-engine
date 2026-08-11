# AGENTS.md — 自動通訳くん

<<<<<<< HEAD
会議アプリ非依存のリアルタイム通訳コクピット(macOS / Electron)。会議音声はシステム出力タップで
取得し、既定デバイスは変更しない。日英中+auto。
**Fnダブルタップ=逐次通訳** / **ヘッダートグル=同時通訳**(クラウドモード専用)。
処理モードは **ローカル**(macOS内蔵AI)/ **クラウド**(API)。**STTは両モード共通で常にオンデバイス**。
=======
Zoom/Meet/Teams非依存のリアルタイム通訳デスクトップアプリ(macOS / Electron)。
システム出力タップで会議音声を取得する(既定デバイス無変更, R15)。日英中+auto対応。
通訳は2方式(R19 v3): **Fnダブルタップ=逐次通訳**(生声を遮断→確定タップ後にAI音声のみ送出)/
**ヘッダー「同時通訳」トグルスイッチ=同時通訳**(Listen中の常時セッション。翻訳AI音声のみを仮想マイクへ送出=R19 v4で原声ミックス廃止)。
>>>>>>> master

> この文書は**索引**です。規則と「いつ効くか」だけを置き、理由と適用箇所はリンク先にあります。
> ここを長くしないこと。詳細を足したくなったら PRINCIPLES.md か ANTIPATTERNS.md へ書く。

## 読む順

| # | 文書 | いつ読むか |
|---|---|---|
| 1 | [docs/PRINCIPLES.md](docs/PRINCIPLES.md) | **実装前に必ず**。不変条件の完全形とモード×レーン表 |
| 2 | [docs/ANTIPATTERNS.md](docs/ANTIPATTERNS.md) | **詰まったら最初に**。症状インデックスから引く |
| 3 | [docs/SPECS.md](docs/SPECS.md) | 挙動を変えるとき。現行仕様⇔テスト対応表(先にここを更新) |
| 4 | [docs/REQUIREMENTS.md](docs/REQUIREMENTS.md) | 要求 R1〜R24 + 受け入れ検証 V1〜V11。**唯一の正** |
| 5 | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | レイテンシ予算・モデル選定の根拠 |

文書全体の役割分担は [docs/README.md](docs/README.md) を参照。

## 不変条件(違反すると実地事故になる)

**作業原則**

- **CORE-0 修正はインスタンスでなくクラスに適用する** — 直したら「同じ性質を持つ他の箇所」を
  列挙し、全部直すか直さない理由を書く。実地事故4件すべてがこの様式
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
npm run build        # プロダクションビルド
npm run test:e2e     # 仮想エージェントE2E(V1/V2/V5/V8)。音声経路変更後は必須
npm run test:listen  # ローカルSTT結合スモーク(Electron不要)
npm run test:tap     # システム出力タップの実機スモーク
npm run setup:models # whisperモデル取得(data/models/。auto言語に必須)
```

## リポジトリ地図

```
src/main/            Electronメイン(パイプライン・設定・ホットキー・音声ルーティング)
<<<<<<< HEAD
  listen.ts          相手ch+自分ch(me)の書き起こし→翻訳→議事録
  speak.ts           通訳状態機械(idle/recording/translating/speaking + live)
  audioPlan.ts       ルーティング計画の純関数 / audioSetup.ts が実行系
  audio/ingest.ts    ChannelIngest: キャプチャ→AudioJournal のロスレス取込口(CORE-2)
  pipeline/stt/      serverPool(ch別whisper)+ appleSpeech + scheduler + streamingSession
  pipeline/translate/ appleMt(lane別)/ openai / realtimeSpeech
  pipeline/simul/    liveエンジン境界 + SimulEngine(逐語コミット型)
  pipeline/          appleFm(llm-apple)/ llm.ts / tts / minutes / profile / diarize
  speak/             audioRoute(仮想マイクのトランザクション)+ consecutive / live
src/preload/         contextBridge(チャンネル検証付き)
src/renderer/        コクピットUI(React)+ audio/(capture・speakStream・診断)
src/shared/          型・IPC定数・純ロジック(langs/micRouting等)← テストの主対象
scripts/             Swiftヘルパー(audio-setup, audio-tap, stt-apple, llm-apple 等)とE2E
tests/               vitest。describe に仕様IDを書く
vendor/              whisper.cpp(arm64+Metal)・ビルド済みSwiftヘルパー
```

=======
  listen.ts          Listen: 相手ch+自分ch(me)の書き起こし→翻訳→議事録(言語ライブ切替+訳バックフィル)
  speak.ts           通訳状態機械(idle/recording/translating/speaking + live=同時通訳セッション)
  audioPlan.ts       ルーティング計画の純関数(テスト対象)/ audioSetup.ts が実行系
  pipeline/          stt(localWhisper既定)/ translate(LLM+realtimeSpeech)/ tts / minutes / llm.ts
  pipeline/stt/      serverPool(ch別whisperプロセス)+ whisperClient + scheduler + streamingSession
  pipeline/simul/    liveエンジン境界(LiveInterpreterSession)+SimulEngine(逐語コミット型自前通訳)
  speak/             audioRoute(仮想マイクルートのトランザクション)+ consecutive/live(状態機械分割)
  audio/ingest.ts    ChannelIngest: キャプチャ→AudioJournal(shared)のロスレス取込口(S1-12)
src/preload/         contextBridge(チャンネル検証付き)
src/renderer/        コクピットUI(React)+audio/(capture・speakStream・診断)
src/shared/          型・IPCチャンネル定数・純ロジック(micRouting等)← テストの主対象
scripts/             Swiftヘルパー(audio-setup, audio-tap, fn-listener)とE2E/スモーク
tests/               vitest。仕様IDをdescribeに書く
vendor/              whisper.cpp(arm64+Metal自前ビルド)・NinjaMic pkg(仮想マイク)・ビルド済みヘルパー
```

## 不変条件(壊すと事故になる)

- **キャプチャ層は神聖(Audio Engine v4)**: キャプチャ(タップ/マイク)〜STT投入の間に音声フレームを
  破棄するコードを置かない。フェーズ・セッション状態・過負荷を理由にした破棄は全て禁止。
  「出す/出さない」の判定はテキスト意味層(gateSttEvent系純関数)だけで行う
- **whisper-serverはチャンネル別プロセス(S1-9)**: 相手ch専用(:8178)と自分ch/Speak共用(:8179)を
  分離(config.localWhisper.ports)。単一プロセス共有へ戻すと相手の書き起こしが自分の発話でブロックされる
- **音声トポロジ(S6-9 タップ方式, R15)**: 既定デバイスは変更しない。会議音声=システム出力タップ
  (vendor/bin/audio-tap)、自分の生声=会議アプリが実マイクを直接使用。**通訳区間(逐次PTT/同時live)のみ**
  既定入力→仮想マイク(NinjaMic 16ch)へ一時切替し、idle復帰で必ず復元(speak.ts setState)。
  仮想マイクに流すのは 逐次=AI音声のみ(確定タップ後。録音中はmainでバッファ=S8-9)/
  同時=翻訳AI音声のみ(R19 v4で原声ミックス廃止)。既定出力・音量に触れるコードを追加しない
- **IPCチャンネルは src/shared/ipc.ts の定数のみ**。文字列直書き禁止
- **APIキーはmainプロセスのみ**(GUI設定→process.env)。rendererへ渡さない
- **プロバイダはinterface越し**。ベンダーSDK型を pipeline/*/ の外に漏らさない
- **音声はPCM16/16kHz mono**に正規化してからパイプラインへ(Realtime通訳のみ24kHzへ内部変換)
- **whisperへのリクエストはlanguageを必ず明示**('auto'含む。省略するとen固定になり幻覚訳が出る)
- **特定言語ペアのハードコード禁止(R23)**: 機能・プロンプト・閾値は「自分の言語/相手の言語」の
  パラメータで書く(既定値ja/enは設定値経由でのみ参照)。言語のライブ切替(S11)後も壊れないこと。
  新機能のテストは非既定ペア(zh含む)を最低1ケース含める
- **レイテンシ最優先**。同期待ち・バッファ追加はARCHITECTURE.mdの予算と突き合わせる
- モデルID・プロバイダ選択・閾値は src/main/config.ts に集約。ハードコード禁止

>>>>>>> master
## この環境の罠

- Homebrewが**x86_64(Rosetta)**。ML系バイナリは vendor/ の arm64+Metal ビルドを使う
- Swiftヘルパーは mtime で自動リビルド(vendor/bin/ が古いと起動時に swiftc が走る)
- mainプロセスのフェーズ詰まりは全機能を巻き込む。遷移を足したら「戻れない経路」を必ず確認(R10)
- その他は [ANTIPATTERNS.md](docs/ANTIPATTERNS.md) の症状インデックスから引く

## 分業体制

Claude=PM(仕様・タスク分解・レビュー・E2E受け入れ・統合)/ Codex CLI=実装者。
**指示書には必ず含める**: 対象ファイル / 仕様ID / **関連CORE** / **関連AP** / 受け入れ条件。
