# T147 Packet B 実装報告

## ① 変更ファイル
- 仕様/契約: `docs/SPECS.md`, `src/shared/minutesRecord.ts`, `src/preload/index.ts`
- UI: `ConfirmSheet.tsx`, `MinutesPanel.tsx`, `minutesLinkage.ts`, `App.tsx`
- entitlement: `useMinutesStudioEntitlement.ts`, `commercial/account.tsx`
- 文言: `src/shared/locales/{ar,de,es,fr,hi,id,ko,pt-BR,vi,zh-Hans}.json`
- テスト: `confirmSheet.test.tsx`, `minutesStudioEntitlement.test.tsx`, `t146EntitlementAudit.test.tsx`, `minutesLinkage.test.ts`

## ② SPECS
- S74-3(v2): 確定シートの選択・題名提案・独立読取・OFF表示。
- S74-5(v2): 単一 linkage selector と課金/認証変更への追従。

## ③ 検査
- 対象 Vitest: 7 files / 22 tests PASS。`git diff --check` PASS。
- `npm run typecheck`: Packet A 未統合の `src/main/minutesConfirm.ts` 7件のみ FAIL。
- `npm test`: 328 files / 3214 tests PASS、14 files / 23 tests FAIL、1 file / 67 tests SKIP。
- 失敗は sandbox の Swift ModuleCache/IPC socket/loopback EPERM、native shortcut、既存 helper hash 不一致。担当テストは緑。
- `npm run check:docs`: 既存参照欠落 23 件 + worktree 外 pricing checker 不在で FAIL。追加行起因なし。

## ④ 未解決・要確認
- Packet A で main を新 `MinutesConfirmRequest/Result` と `minutesRecordGet` 契約へ合流後、全体 typecheck の再実行が必要。
- PM/owner 実機確認: TCC 未許可で sheet 開閉時に prompt なし、Google 送信先表示、320〜1280px/200%/theme/keyboard/RTL/両 edition。
- CORE-0 同性質箇所: 候補・設定・一覧の結合読取は ConfirmSheet のみ、minutes studio entitlement の複製 hook なし。

## ⑤ PM への質問
- Packet A 統合後に上記 7 型エラーが消えることを合流 gate にしてよいか。
