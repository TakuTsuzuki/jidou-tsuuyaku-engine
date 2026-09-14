# 自動通訳くん

言葉の違う相手とも、内容を理解し、自分の言葉で話し、会議の記録を残せるmacOSアプリです。

自動通訳くんは、会議の文字起こしと議事録を基本に、リアルタイム翻訳、逐次通訳、同時通訳を一つの画面で扱います。
Zoom、Google Meet、Microsoft Teamsなどの個別拡張に依存せず、macOSのシステム音声とマイクを使います。

## 会議でできること

| 機能 | 利用者にできること |
|---|---|
| **文字起こし** | 相手と自分の発言をリアルタイムで表示し、話者と時系列を保ったまま保存します。 |
| **翻訳** | 相手と自分の言語が異なるとき、原文と訳文を対応させて表示します。会議中に言語を変更できます。 |
| **議事録** | 会議中に要点を更新し、終了後に文字起こしを根拠とした詳細議事録を出力します。音声を保存しなくても利用できます。 |
| **通訳** | 自分の発言を相手の言語のAI音声に変えます。話し終えてから届ける逐次通訳と、Boost中に継続して届ける同時通訳があります。 |

この文書では、画面に訳文を出す処理を**翻訳**、訳した音声を相手に届ける機能を**通訳**と呼び分けます。

相手と自分に同じ言語を選べば、翻訳を出さず、文字起こしと議事録に集中した使い方もできます。

## 端末内モードとBoost

新しい会議は、端末内モードで始まります。
Boostは、高性能なクラウド処理や同時通訳が必要な会議で、利用者が明示的に選ぶ会議単位のモードです。

| | 端末内モード | Boost |
|---|---|---|
| 処理場所 | Macの端末内 | クラウド |
| 文字起こし | Apple SpeechAnalyzer（8言語） | 同じApple SpeechAnalyzer |
| 翻訳と議事録 | Macが対応するApple機能 | クラウドLLM |
| 通訳 | 逐次通訳 | 逐次通訳、同時通訳 |
| クラウド送信 | しない | 確認後に音声と会議内容を送信 |

Boostを選んでも、APIへの接続や必要な処理レーンが確認できるまで、画面と実際の処理をBoost中とは扱いません。
通信障害時は問題を表示し、可能な処理を端末内で継続します。

## Personal版とCommercial版

2つのeditionは、会議UI、文字起こし、翻訳、議事録、通訳の共通コアを共有します。
違いは、クラウドAPIの認証と請求を誰が持つかです。

| | Personal | Commercial |
|---|---|---|
| 対象 | 所有者の日常利用と開発 | 顧客向けの有料サービス |
| ログイン | 不要 | 必要 |
| クラウド認証 | 利用者自身のOpenAI APIキー | Commercial account |
| API経路 | アプリからOpenAIへ直接接続 | 課金serverのrelayを経由 |
| 課金 | OpenAIから利用者へ直接 | プランまたはプリペイド利用枠 |

Personal buildはCommercialの認証、決済、課金API、relayを含みません。
PRごとに両editionを同じrevisionでcompileし、共通コアの分岐と意図しない混入をCIで検査します。

## 基本的な使い方

1. 相手の言語と自分の言語を選びます。
2. 「開始」を押し、文字起こしと議事録を始めます。
3. 会議中は原文と訳文、更新中の議事録を確認します。
4. 自分の発言を通訳したいときは、画面下の「逐次通訳する」、またはBoost中の「同時通訳」を使います。
5. 会議を停止し、文字起こしと議事録を保存または書き出します。

音声の永続保存は既定でオフです。
「音声を保存」を利用者が明示的に有効にした期間だけ、録音ファイルを保存します。

## 対応環境と言語

- 現行のパッケージ対象はApple Silicon搭載MacとmacOS 26.0以上です。
- 選択できる言語は、英語、日本語、中国語（簡体字）、韓国語、スペイン語、フランス語、ドイツ語、ポルトガル語（ブラジル）、ヒンディー語、インドネシア語、ベトナム語、アラビア語です。
- 言語を選択できることは、すべての組み合わせで同じ翻訳品質を保証することを意味しません。
- 端末内翻訳と端末内議事録の利用可否は、Macの対応状況によって異なります。
- 通訳音声を会議相手へ届けるには、NinjaMicとmacOSの権限設定が必要です。

## プライバシーとAPIキー

- 端末内モードでは、会議の音声と内容をクラウドへ送信しません。
- Personal版のBoostは、利用者が設定画面に登録したOpenAI APIキーでOpenAIへ直接接続します。
- APIキーはmain processが保存し、rendererへ返しません。
- `.env`は開発用のローカルfallbackであり、Gitの追跡対象外です。APIキーをcommit、issue、テスト証跡へ書かないでください。
- push前とGitHub CIで、Git全履歴の秘密情報をgitleaksで検査します。

## 開発環境

開発には、macOS 26.0以上のApple Silicon Mac、Node.js 20.19.3、npm 10.7.0、CMake、Xcode Command Line Toolsが必要です。

リポジトリの基本検査は次のコマンドで実行できます。

```bash
npm ci
npm run typecheck
npm test
npm run build:compile:personal
npm run build:compile:commercial
```

完全なPersonal `.app`のbuildには、Gitに含めていない正本入力が必要です。

- `data/models/speaker/eres2netv2_zh.onnx`：所有者が管理するhash固定モデル
- `drivers`：engineと同じ親directoryに置いたcleanな`jidou-tsuuyaku-drivers`、または`JIDO_DRIVERS_SOURCE_ROOT`で明示したリポジトリ

これらの入力が揃った環境で、次を実行します。

```bash
npm run build:personal
```

出力は`dist/personal/mac-arm64/自動通訳くん.app`です。
通常のPersonal buildは、証明書が開発Macにあってもad-hoc署名へ正規化します。
Developer ID署名と公証は、実装を固定した正式リリースのartifact factoryだけで行います。

GitHubのsource cloneだけで完全な配布物を作れる状態ではありません。
開発参加者には、リポジトリ所有者が必要なbuild入力を別途共有します。

## 開発状態

現在は未リリースです。
Personal版は所有者Macでの日常利用とprivate source betaを対象にしています。
第三者への`.app`配布は、Developer ID署名、公証、新規Macへの導入検証が完了するまでHOLDです。

## 開発者向け文書

- [文書索引](docs/README.md)
- [現行仕様](docs/SPECS.md)
- [要求と検証項目](docs/REQUIREMENTS.md)
- [設計原則](docs/PRINCIPLES.md)
- [過去の事故と再発防止](docs/ANTIPATTERNS.md)
- [貢献ガイド](CONTRIBUTING.md)

ライセンスはProprietaryです。
[LICENSE](LICENSE)を参照してください。

現行の会議・表示言語は英語、日本語、中国語（簡体字）、韓国語、スペイン語、フランス語、ドイツ語、ポルトガル語（ブラジル）の8言語です。Whisperと追加言語は将来対応で、現在のappでは起動・ダウンロードしません。
