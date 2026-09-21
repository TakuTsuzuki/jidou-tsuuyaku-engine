# Packet 5 実装報告

## ① 変更ファイル
- `docs/SPECS.md`
- `src/shared/entitlements.ts`
- `src/renderer/src/billing/useMinutesStudioEntitlement.ts`
- `src/renderer/src/App.tsx`
- `src/renderer/src/components/MinutesPanel.tsx`
- `src/renderer/src/components/SettingsModal.tsx`
- `src/shared/locales/{ar,de,es,fr,hi,id,ko,pt-BR,vi,zh-Hans}.json`
- `tests/entitlements.test.ts`
- `tests/minutesStudioEntitlement.test.tsx`

## ② SPECS
- 追加: `S74-5`

## ③ 検査
- `npx vitest run tests/entitlements.test.ts tests/minutesStudioEntitlement.test.tsx tests/uiCopyCoverage.test.ts tests/specsTestColumn.test.ts`: 4 files / 14 tests PASS
- `npm run typecheck`: PASS
- `npm test`: 317 files / 3150 tests PASS、13 files / 14 tests FAIL、1 file / 67 tests SKIP
- 全体失敗は sandbox の Swift module cache・Unix socket/port EPERM、native shortcut 実機制約、packaging 環境依存。Packet 5 対象は PASS。
- `npm run check:docs`: FAIL(既知の worktree 合成ルート参照23件 + worktree 外 pricing checker 不在)。追加リンク警告なし。

## ④ 未解決・要確認
- cwd 外禁止のため root `pricing-policy*` は未読。指示の fallback `plan !== 'free'`(大小文字正規化)を実装。
- main IPC 拒否は Packet 3 範囲のため未実装。TCC/Google Calendar 実機操作なし。

## ⑤ PM への質問
- 統合時に root pricing policy の正式 plan ID と、未知 plan を有料扱いする暂定 fallback の整合を再確認してください。
