# T129 — 2026-08-30ブラインド監査 修正wave(計画)

正本監査: root [BLIND-RELEASE-AUDIT-2026-08-30](../../../docs/audits/BLIND-RELEASE-AUDIT-2026-08-30.md)
(engine `2178c48` を6チェーン独立監査。NO-SHIP=W1の1件+重要9件)。

本waveは監査所見のうち**コード修正で閉じられるもの**を6タスクに分解する。
J-4(NinjaMic pkg署名×公証)/J-5(factoryヘルパーentitlement)はfactory実走時の検査項目、
J-8(3ツリー契約整合)はserver canon統合のDoD項目としてwave外(owner裁定・工程側)。

## タスク表

| ID | 所見 | 内容 | 対象領域 | 優先 |
|---|---|---|---|---|
| [T130](T130-whisper-rpath-fix.md) | **W1(致命)** | whisper同梱バイナリのrpath可搬化+ロード可能性smoke | scripts/whisper資産 | ship blocker |
| [T131](T131-stt-retry-tap-resilience.md) | J-1, J-2 | STT再試行予算の恒久枯渇とtap再起動嵐後の恒久沈黙の解消 | listen.ts, systemTap.ts | 高 |
| [T132](T132-speaker-embed-packaged-resolution.md) | J-3 | speaker-embedヘルパーのパッケージ版モジュール解決 | embedClient, config | 高 |
| [T133](T133-packaged-swiftc-closure.md) | J-9 | mtimeベースswiftc再ビルドの配布版無効化(P23のクラス適用) | audioSetup, hotkeys, apple系 | 高 |
| [T134](T134-main-last-resort-hardening.md) | J-6 | 破棄済みwindow生send排除+main最終防衛線 | index.ts | 高 |
| [T135](T135-relay-language-enum-core12.md) | J-7 | translation_result言語validatorのCore12整合(CORE-5) | commercial/relay/protocol.ts | 中 |

## 実施方式(T113ハーネス再利用)

- 実装者: Codex CLI `gpt-5.6-sol`。タスクごとに
  `git worktree add -b wave/T13n <scratch>/wt/T13n HEAD` + `ln -s` でnode_modules共有
- 各タスクとも: **対象ファイル外変更禁止 / TDD(テスト先行) / docs変更禁止(PM=Claudeが統合時に
  SPECS・ANTIPATTERNSを更新) / 明示ファイル指定add / push禁止**
- worktreeの既知環境失敗(sandbox localhost bind不可・兄弟repo不在fixture・vendor/bin未生成)は
  コード起因と混同しない。**最終ゲートは実ツリーで回す**

## 統合順とゲート

1. merge順: T130(scripts独立) → T135(protocol独立) → T132 → T133 → T131 → T134
   (T131/T134はindex.ts近傍で競合し得るため最後に順次)
2. 実ツリーゲート: `npm test` + `npm run typecheck` 全緑
3. **不具合閉塞の直接確認(負のoracle込み)**:
   - W1: 修正前バイナリが新検査でFAIL、再materialize後の `whisper-server` が実行起動
     (dyldロード成功)+LC_RPATHに絶対tempパス無し
   - J-1: 会議中の断続的セッション成功→失敗を6回以上跨いでも書き起こしが復帰する(unit)
   - J-2: 1分6回超のtap exit後も再起動が継続する(unit)
   - J-3: パッケージ版レイアウトでのモジュール解決パスがユニットで固定+実パッケージ起動で
     helper ready(PMが実機確認)
   - J-9: packaged判定下でswiftcが呼ばれないことをunitで固定
   - J-6: index.tsに生 `cockpit?.webContents.send` が残らない+last-resortハンドラ存在
   - J-7: ko/zh含む非既定ペアのtranslation_resultがvalidator通過、未知言語は拒否(unit)
4. 音声経路(T131)はE2E V1/V2/V5/V8を実ツリーで実行
5. SPECS.md反映+ANTIPATTERNSへW1を1件追加(リリース資産は「バイト固定」でなく
   「ロード可能性」まで検査する)はPMが統合コミットで実施

## 統合結果(2026-08-30)

- T130〜T135全採用・競合ゼロでmerge済み。実ツリーゲート=unit 1667/1667+typecheck+
  E2E V1/V2/V5/V8/V11/V13 全緑、`test:listen`で再ビルドwhisperの実起動を確認
- W1負のoracle実証: 旧バイトで新検査FAIL→再materialize→検査PASS+`@loader_path`のみ+実行成功
- **wave外の追加修正(ユーザー実機発見)**: lifecycle終端ラベルの顧客表面漏れ4面を閉塞
  (S51-6 / AP-50、commit `2a4ca06`)
- SPECS反映=S1-12(v4)・S6-9改2・S51-1〜S51-6、AP追加=AP-49/AP-50
