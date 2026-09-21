# CODEX REPORT — T146 Packet 1

## ① 変更ファイル
- `docs/SPECS.md`
- `src/shared/minutesRecord.ts`
- `src/shared/minutesStructured.ts`
- `src/main/minutesStore.ts`
- `src/main/pipeline/minutes/DetailedMinutesGenerator.ts`
- `src/main/listen.ts`
- `tests/minutesRecord.test.ts`
- `tests/minutesStore.test.ts`
- `tests/detailedMinutesGenerator.test.ts`

## ② SPECS
- S74-1: 構造化議事録・NoteRecord・inputHash/revision・atomic minutes.json。

## ③ 検査
- `npx vitest run ...` (対象7 files): 52 passed / 0 failed。
- `npm run typecheck`: PASS。
- `npm test`: 3147 passed / 14 failed / 67 skipped (実装対象はPASS)。
- `npm run check:docs`: FAIL (既存・worktree合成ルートの参照欠落23件 + pricing checker path不在)。追加S74リンク警告なし。

## ④ 未解決・要確認
- 全テスト失敗は sandbox の Swift ModuleCache/Unix socket/OS shortcut 制限と既存packaging系。
- `MinutesFactKinds.ts` の action/decision判定は日英語彙中心でzh actionを落とすが、並列境界外のため未修正。
- Packet 1 に実機/TCC/カレンダー確認項目なし。

## ⑤ PM への質問
- zh の action/decision 語彙対応を別packetで起票するか。
