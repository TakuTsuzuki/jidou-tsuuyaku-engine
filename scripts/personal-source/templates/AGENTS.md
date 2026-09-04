# AGENTS.md

このリポジトリは自動通訳くんPersonal版の共同デバッグ用ソースである。

## 境界

- editionはPersonal固定とし、管理サービスの認証、課金、relay実装を追加しない。
- OpenAI APIキーをソース、`.env`、テストfixture、ログ、Issueへ保存しない。
- APIキーはmain processだけが扱い、rendererへ返さない。
- 共通状態モデルを画面ごとに再解釈せず、単一のpresentation selectorから表示する。
- 文字起こし、議事録、翻訳、通訳の各レーンを相互にブロックさせない。

## 完了条件

```bash
npm run check:personal-boundary
npm run typecheck
npm test
npm run build
npm run preflight:dist -- --edition=personal --bundle-only
```

音声経路を変えた場合は、変更した経路を実機でも確認し、確認環境と結果をPull Requestへ記録する。
