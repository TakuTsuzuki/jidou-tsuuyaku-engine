# AGENTS.md — 自動通訳くん

Zoom/Meet/Teams非依存のリアルタイム通訳デスクトップアプリ(macOS / Electron)。
システム出力タップで会議音声を取得する(既定デバイス無変更, R15)。日英中+auto対応。
通訳は2方式(R19 v3): **Fnダブルタップ=逐次通訳**(生声を遮断→確定タップ後にAI音声のみ送出)/
**ヘッダー「同時通訳」トグルスイッチ=同時通訳**(Listen中の常時セッション。翻訳AI音声のみを仮想マイクへ送出=R19 v4で原声ミックス廃止)。

## 文書の役割分担(この順に読む)

1. **docs/REQUIREMENTS.md** — 要求仕様 R1〜R23+受け入れ検証 V1〜V11。**唯一の正**
2. **docs/SPECS.md** — 実装仕様⇔テスト対応表(仕様ID S1〜S16)。挙動を変えるなら先にここを更新
3. **docs/ARCHITECTURE.md** — 設計判断・レイテンシ予算・モデル選定の根拠
4. **docs/DESIGN-AUDIO-ENGINE-V4.md** — 音声系再設計(2026-08-07)の設計書。W1〜W4の実装はこれに従う

## コマンド(すべて検証済み)

```bash
npm run dev          # 開発起動(electron-vite)。mainプロセス変更は再起動が必要
npm test             # vitest(純ロジック)。コミット前必須
npm run typecheck    # tsc --noEmit。コミット前必須
npm run build        # プロダクションビルド
npm run test:listen  # ローカルSTT結合スモーク(Electron不要)
npm run setup:models # whisperモデル取得(data/models/)
npm run test:e2e     # 仮想エージェントE2E(V1/V2/V5/V8)。音声経路変更後は必須
npm run test:tap     # システム出力タップの実機スモーク
```

## 完了の定義

1. `npm test` と `npm run typecheck` が通る(新挙動はテストを**先に**書く=TDD)
2. 音声経路に触れた変更は、ユニットテストだけで「直った」と主張しない。
   E2Eセルフチェック(REQUIREMENTS §V)を通すか、通せない理由と実機確認手順を明示する
3. 挙動変更は SPECS.md(必要なら ARCHITECTURE.md)を同時に更新する

## リポジトリ地図

```
src/main/            Electronメイン(パイプライン・設定・ホットキー・音声ルーティング)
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

## この環境の罠

- Homebrewが**x86_64(Rosetta)**。ML系バイナリはbrew版を使わず vendor/ のarm64+Metalビルドを使う
- mainプロセスのフェーズ詰まりは全機能を巻き込む(例: speaking固着→Listen停止)。
  フェーズ遷移を追加したら必ず「戻れない経路がないか」を確認する(R10)
- 会議アプリのマイクは「システムと同一(Same as System)」前提。特定デバイス固定だと通訳AI音声が
  届かない(診断はセットアップ画面)。Meetの固定解除は自動化しようとしない(R11-4参照)
- Swiftヘルパーは mtime で自動リビルドされる(vendor/bin/ が古いと起動時に swiftc が走る)

## 分業体制

Claude=PM(仕様・タスク分解・レビュー・E2E受け入れ・統合)/ Codex CLI=実装者。
Codexへの指示書には対象ファイル・仕様ID・受け入れ条件を必ず含める。
