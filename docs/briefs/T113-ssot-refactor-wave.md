# T113: SSoT監査Wave — リファクタリング計画(T114〜T128)

**発行**: PM(Claude) 2026-08-26 / **実装**: Codex CLI(`gpt-5.6-sol`)×並列 / **前提commit**: `3d912f3`

## 0. なぜやるか(CORE-0b)

2026-08-26の全コード監査(ドキュメント非参照・SSoT観点)で、重大度「高」14件を検出した。
個々のモジュールは健全だが、**同じ事実の正が複数箇所にある**ことに起因する欠陥が
「境界(TS⇔Swift、main⇔renderer、engine⇔kakigori-server)」と「状態ミラー」に集中している。
本waveは高14件+境界防御1件を、**相互独立な15タスク**(T114〜T128)に分解して並列実装する。

**前提(消えたら再検討)**:
- 現検証buildのUIは4言語(Core上限12)。T105/T106(57言語)は未実装。T119はT105を先取りしない。
- T103のbilling reducer設計(純粋reducer)は監査済みの採用決定。T123はreducerを廃止せず配線を直す。
- 監査の指摘はコード引用で裏取り済み。ただし行番号は実装時点で再確認すること。

## 1. タスク一覧と並列性

| # | タスク(指示書) | 監査発見 | 主要ファイル | 並列グループ |
|---|---|---|---|---|
| T114 | [音声ルートの観測ベース再同期](T114-audio-route-resync.md) | A-1 | speak/audioRoute.ts | 独立 |
| T115 | [実マイク解決の一本化](T115-mic-resolution-unify.md) | A-2 | micResolve/speak/audioPlan | 独立 |
| T116 | [TS⇔Swift境界契約の統一](T116-swift-boundary-contract.md) | A-3 | scripts/*.swift, audio/ | 独立 |
| T117 | [文末記号の単一定義](T117-sentence-end-ssot.md) | B-2 | shared/simul, simul/ | 独立 |
| T118 | [速報訳の複数ターゲット対応](T118-provisional-multi-target.md) | B-3 | translate/provisional.ts | 独立 |
| T119 | [対応言語集合のカタログ導出](T119-lang-set-from-catalog.md) | C-1 | shared/langs.ts, stt/ | micRouting小競合→T120と統合順序 |
| T120 | [me取込停止クロックのフェーズ境界化](T120-force-resume-clock.md) | D-3, E-1 | micRouting, listen.ts | 同上 |
| T121 | [APIキー・クラウド活性のSSoT](T121-credentials-ssot.md) | D-1, D-2 | settings/index/cloudHealth ほか | index.ts競合→T124/T125と統合順序 |
| T122 | [購入resumeの412復旧](T122-purchase-resume-412.md) | F-1 | purchaseCoordinator.ts | 独立 |
| T123 | [billing状態のreducer一本化](T123-billing-reducer-rewire.md) | F-2 | renderer/billing, App.tsx | App.tsx競合→T124と統合順序 |
| T124 | [renderer再同期の対称化](T124-renderer-resync.md) | E-2 | App.tsx, ipc.ts, index.ts | 同上 |
| T125 | [listen専用セッションの言語即時反映](T125-listen-live-lang.md) | C-2 | language/, index.ts | index.ts競合 |
| T126 | [legacy言語フィールド撤去](T126-legacy-lang-fields.md) | C-3 | types/settings/Store | 独立 |
| T127 | [relayワイヤ境界の防御統一](T127-relay-wire-guard.md) | 中(relay) | relay/{protocol,client,http} | 独立 |
| T128 | [議事録LLMのレーン固定](T128-minutes-lane-pin.md) | B-1 | listen.ts(局所) | listen.ts小競合→T120後に統合 |

実装は**全タスク並列**(各自のgit worktree)。競合は「統合順序」でPMが解決する:
`独立群 → T119 → T120 → T128 → T121 → T125 → T124 → T123`。

## 2. 界面原則(全タスク共通の制約)

**決済(kakigori-server)⇔アプリ(engine)の界面は製品非依存に保つ。**

- wire語彙はserver契約(kakigori-server `docs/contracts/` が正本)の中立語彙のまま扱う
  (pack/credit/quota/attempt/etag)。**通訳・会議・分などの製品概念をwire層・adapter層に持ち込まない**。
- wire→製品語彙の変換は**engine側の単一adapter**(1箇所)で行う。renderer・複数モジュールに
  同じ変換を複製しない(監査でquota→MoneySnapshot変換の二重実装を検出済み)。
- server応答の構造はengine側で検証してから使う(無検証キャスト禁止)。契約変更は
  rootの契約・互換性表の同時更新が必要(root DOC-STANDARDS)。
- 該当タスク: T121・T122・T123・T127。PMが統合時にこの観点で差分レビューする。

## 3. 受け入れテスト設計(acceptance matrix)

各タスク指示書の受け入れ条件が正。共通ゲート:

1. **全タスク**: `npm test`(既存全緑+新規テスト)+ `npm run typecheck`。新規テストの
   describeに仕様IDを書く(T112の検査が強制)。テストを先に書く(TDD)。
2. **音声経路に触れるタスク**(T114/T115/T116/T120): ユニットだけで「直った」と主張しない。
   PMが統合ブランチで `npm run test:e2e`(V1/V2/V5/V8)を実行して受け入れる。
   T116はさらに実機スモーク(`npm run test:tap` / `npm run test:listen`)をPMが実施。
3. **CORE-5**: 新規テストは非既定ペア(zh含む)を最低1件(特にT117/T118/T119/T125)。
4. **障害再現テスト**: 各タスクは「監査が書いた食い違いシナリオ」をそのまま再現する
   red→greenテストを必ず1本含む(例: T114=off失敗後のexitが再試行される、
   T122=412後にconfirmが復旧する)。
5. **billing系**(T121/T122/T123/T127): server実物なしで受けるため、契約準拠のfixture/fake
   (既存のE2E fixtureパターン)で駆動する。staging実測はPM残作業として別途。

## 4. 実装者への共通指示

- 変更は自分のworktreeのみ。`git add -A` 禁止(対象ファイルを明示add)。commitはタスク単位。
- **対象ファイル欄以外のファイルを変更しない**(必要が生じたら停止して報告)。
- SPECS.md / ANTIPATTERNS.md / PRINCIPLES.md は**変更しない**(並列衝突回避のためPMが
  統合時に一括更新)。最終報告に「SPECSへ提案する行」「ANTIPATTERNSへ提案する1件」を含める。
- 挙動の分からない点はコード内コメントの仕様ID(Sxx/Rxx)→ `docs/SPECS.md` の該当行で確認してよい
  (読み取りのみ)。

## 5. Phase 2 backlog(本waveに含めない・中重要度の構造課題)

確定transcriptの単一リポジトリ化(listen.ts 4コレクション) / AppStatus.messageのハブ化 /
listen.ts責務分割 / TTS二重チャンク化の解消 / 失敗閾値3層の一元化 / llm.ts検出とレーン生成の分離 /
Apple系ヘルパークライアント基盤共通化 / LanguageController V1死層の削除(T104と要調整) /
エラーコピー表・言語ラベル表・ヘッダーバッジ2系統の統合 / デバイス監視のイベント駆動化 /
relay wire型のcodegen化(server契約から生成) / debugServerの本番経路共有。

## 6. 完了の定義(wave)

全15タスクが受け入れ済み+統合ブランチで `npm test`・`typecheck`・`test:e2e` 緑+
SPECS/ANTIPATTERNS更新済み+`npm run check:docs` 緑、でmasterへマージ。
