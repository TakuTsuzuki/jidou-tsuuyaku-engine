# T133 — mtimeベースswiftc再ビルドの配布版無効化(J-9、P23のクラス適用)

## 背景(監査所見J-9)

P23「配布物のproduction consumerは実行時compileへfallbackしない」は
`ensureDiagnosticsHelper`(audioSetup.ts:44-50)と audio-play にのみ適用され、以下は今も
mtime比較で `swiftc` を起動しうる:

- `src/main/audioSetup.ts` `ensureHelper`(audio-setup。**catchなしでaudioStatus()ごと死ぬ**)
- `src/main/hotkeys.ts` `ensureBinaryAndRun`(fn-listener。⌥Space代替の案内あり)
- `src/main/pipeline/appleFm.ts:101` / `src/main/pipeline/translate/appleMt.ts:48` /
  `src/main/pipeline/tts/appleTts.ts:39`(execFile('swiftc', …)。catchありデグレード)

現状は同梱バイナリとソースのmtime同値+factoryのnormalizeTreeで不発だが、コピー経路が
mtime同値性を崩した瞬間、顧客Mac(Xcodeなし)でswiftcが走って失敗する。監査済み実バンドルで
は不発を確認済み=**動作変更は「packaged時の分岐追加」のみ**で、devの自動リビルドは維持する。

## 対象ファイル(これ以外の変更禁止)

- `src/main/audioSetup.ts`, `src/main/hotkeys.ts`
- `src/main/pipeline/appleFm.ts`, `src/main/pipeline/translate/appleMt.ts`,
  `src/main/pipeline/tts/appleTts.ts`
- 共有ユーティリティを新設する場合は `src/main/helperProcesses.ts` か新規1ファイル
- テスト(`tests/` 配下)

## 関連CORE / AP / 仕様

- CORE-0(P23是正のクラス適用完了)
- P23(実行時compileフォールバック禁止)、AP-09系(ヘルパー管理の管轄化)
- `tests/helperProcesses.test.ts` の宣言表突合を壊さないこと

## 実装要求

1. 「packagedなら: バイナリ存在+実行可否だけ検査し、欠けていれば**swiftcを試みず**
   その系統の既存エラー経路(audioSetup=例外→セットアップ未完了表示 / hotkeys=onStatusで
   ⌥Space案内 / apple系=既存デグレード)へ落とす」共通判定を導入し、5箇所すべてに適用する。
2. packaged判定は既存コードの慣例(`app.isPackaged` 等)に合わせる。テスト容易性のため
   判定を注入可能にする(引数またはopts)。
3. devの挙動(mtime比較→自動リビルド)は変更しない。

## 受け入れ条件(TDD)

1. unit: packaged判定下で5系統いずれも `swiftc` をexecしないことを固定
   (execFile/runをモックし呼び出しゼロをassert)
2. unit: packaged+バイナリ欠落時に各系統の期待エラー経路へ落ちる(audio-setupは明示例外、
   fn-listenerはonStatus、apple系はデグレード)
3. unit: dev判定下では従来どおりリビルド分岐に入る(モックで確認)
4. `npm run typecheck` / `npm test` 全緑(worktree既知環境失敗3件を除く)
5. コミットは対象ファイルのみ明示add。push禁止。docs変更禁止
