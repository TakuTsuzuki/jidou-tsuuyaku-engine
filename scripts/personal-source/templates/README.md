# 自動通訳くん Personal

言葉の違う相手とも、内容を理解し、自分の言葉で話し、会議の記録を残せるmacOSアプリです。

文字起こしと議事録を基本に、翻訳、逐次通訳、同時通訳を一つの会議画面で扱います。
Personal版はログインや課金サーバーを必要とせず、利用者が登録したOpenAI APIキーでOpenAIへ直接接続します。

## このリポジトリの範囲

このリポジトリは、友人企業との試用と共同デバッグに使うPersonal版のソースです。
管理サービス固有の認証、課金、relay実装、運用文書、過去のGit履歴は含みません。

共通UIと状態モデルは製品内部の正本から同期されます。
このため、Boostや利用状態を表す共通の型と表示ロジックは含まれますが、管理サービス版をビルドしたり起動したりはできません。

## 動作環境

- Apple Silicon Mac
- macOS 26以降
- Node.js 20.19.3
- npm 10.7.0
- OpenAI APIキー（Localだけを使う場合は不要）

## 開発

```bash
npm ci
npm run check:personal-boundary
npm run typecheck
npm test
npm run dev
```

APIキーはアプリの設定画面から登録します。
`.env`、ソースコード、Issue、ログへAPIキーを書かないでください。

コンパイルだけを確認する場合は次を実行します。

```bash
npm run build
npm run preflight:dist -- --edition=personal --bundle-only
```

完全な`.app`の生成には、Gitに含めていないwhisper.cpp、話者埋め込みモデル、NinjaMicの正規入力が必要です。
利用用アプリは管理者から別途受け取り、ソース変更は上記のコンパイルとテストで確認してください。

## 変更の返却

通常のPull Requestとして変更を送ってください。
共通実装へ戻せる修正は、管理者が基準タグからの差分をAIで分類し、内部の正本へ選択的に取り込みます。
同期の詳細は[Personalソース同期](docs/PERSONAL-SOURCE-SYNC.md)を参照してください。

## 現在の扱い

開発中のprivate betaです。
正式な配布物ではなく、署名と公証を含むリリース手順の対象外です。
