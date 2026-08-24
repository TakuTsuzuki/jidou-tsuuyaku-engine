# T65: Copilot機能の全面削除(ユーザー判断 2026-08-08「一度も使っていない」)

右ペインのCopilot(発言提案)機能をプロダクトから完全に削除する。
過去の遺産を残さないラディカルな削除で、UI・仕様・テストの全体整合を取る(v8方針と同じ)。

## 削除対象

- `src/renderer/src/components/CopilotPane.tsx`(ファイルごと)
- `src/renderer/src/App.tsx`: suggestion state・SUGGESTION購読・CopilotPane描画・
  onPick→draftEn連携。draftEn自体は残す(SpeakBarの手入力発話は既存機能)
- `src/renderer/src/components/SpeakBar.tsx`: placeholderの「(Copilotをクリックでも入る)」文言
- `src/renderer/src/style.css`: 右カラム(CopilotPane)関連のグリッド/クラス。
  レイアウトは左カラム(発言ログ+LiveMinutes)が全幅を使う2カラム→1カラム構成へ。
  SpeakBar・Headerの配置は壊さない
- `src/main/pipeline/copilot/` ディレクトリごと(Suggester)
- `src/main/listen.ts`: suggester・scheduleCopilot・copilotTimer・copilotReady status
- `src/shared/ipc.ts`: `SUGGESTION` チャンネル定数
- `src/shared/types.ts`: `Suggestion`型・`AppStatus.copilotReady`
- `src/main/config.ts`: copilot関連設定
- テスト: copilot/suggestion参照の除去(debugServer.test.ts / listenThread.test.ts)。
  debugServerの/stateにcopilotReadyが含まれる場合は応答からも除去し、
  `scripts/e2e/` がcopilotReadyを参照していないか確認(参照していたら追従)

## 注意

- **LiveMinutes・翻訳・議事録・プロファイル蒸留は残す**(LLM共用部を壊さない)
- ContextStore/llm.ts/MinutesGenerator内の参照は「copilot用途の断片」だけ削り、
  共用ロジックは温存
- 音声経路に触れない
- docs/SPECS.md: Copilotに言及する行(S13-1等)から文言を削除し、
  末尾に「Copilot機能はユーザー判断で2026-08-08に全面削除(未使用のため)」の注記を追加。
  docs/ARCHITECTURE.mdのCopilot記述(コクピット図含む)も更新
- CLAUDE.mdのリポジトリ地図に`pipeline/copilot`があれば削除

## 受け入れ条件

1. `npm test`全緑 + `npm run typecheck`通過 + `npm run build`成功
2. `grep -rin "copilot\|suggestion" src/ tests/` が0件(コメントの歴史記述も含め除去)
3. レイアウト: 発言ログとLive Minutesが旧Copilot分の幅を使う(CSS目視はPMが実施)
