# T125: listen専用セッション中の言語変更の即時反映

**発行**: PM(Claude) 2026-08-26 / **実装**: Codex CLI(`gpt-5.6-sol`) / **wave**: [T113](T113-ssot-refactor-wave.md)

## 0. なぜ(CORE-0b)

`LanguageController.requestRuntimePairTransition`は`this.state.committed`(通訳機能の開始で
初めて立つ)がnullだと即`return null`(LanguageController.ts:260-261)。`listen.setLangsLive`の
呼び出し元はruntime coordinator経由のみのため、**録音・文字起こしだけのセッション中に
ヘッダーで言語を変えても`ListenPipeline.langs`は開始時の値のまま**になる。

実害: UIは新ペア表示(preferencesスナップショット由来)なのに、listenは旧ペアで翻訳を続け
新言語列が空欄のまま。自分言語を変えた場合は`gateSttEvent`が新言語の自分発話をdropし得る。
setLangsLive自身の仕様(S11系「Listen中の言語変更を即時反映」)と配線が矛盾している。

なお`requestRuntimePairTransition`はnull returnの**前に**revisionを消費する(:259)——この挙動は
単調性維持として意図的の可能性があるため、変更する場合は理由をコメントで書くこと(CORE-0b)。

## 1. 対象ファイル(これ以外を変更しない)

| 種別 | パス |
|---|---|
| 変更 | `src/main/language/LanguageController.ts` および/または `src/main/index.ts`のpreferences確定→runtime反映の配線部 |
| 変更可 | `src/main/language/RuntimeCoordinator`系(存在する場合) |
| 変更禁止 | `src/main/listen.ts`(setLangsLiveの実装・署名は変えない)/ `src/main/index.ts`の486付近(T121領分)・did-finish-load付近(T124領分) |
| テスト | `tests/`のLanguageController/coordinator系 |

## 2. 仕様ID / 関連CORE / 関連AP

S11系(Listen中の言語変更即時反映。setLangsLive周辺コメントとSPECS.md該当行を実装前に必読)/
R23・CORE-5。**T104(初回起動言語profile)はspecified・未実装**: T104が規定する
hydrate gate・snapshotRevision・activeEpochの設計と矛盾する変更をしない(T104指示書の該当節を確認)。

## 3. 設計指示

1. preferences確定(保存成功)後のruntime反映条件を「committed存在」でなく
   **「通訳機能がcommitted」または「listen実行中」**にする。listen専用時は
   epoch遷移(通訳レーンの再構築)を伴わず、`listen.setLangsLive`相当の反映だけを行う経路でよい。
2. 通訳機能開始済みの既存経路(epoch遷移・markCloudReadyの二重照合)は**一切変更しない**。
3. レース: listen開始処理と言語変更が並行した場合に、開始時snapshotと反映が最終的に一致すること
   (最後に確定したpreferencesが勝つ)。

## 4. 受け入れ条件

- 新規テスト(describeにS11系ID):
  1. listen中(通訳未使用)にペア変更→listenのlangsが新ペアになる(red→green)
  2. zhを含むペアへの変更(CORE-5)
  3. 通訳committed済みの既存遷移の非退行(既存テスト緑)
  4. listen停止中の変更は従来どおり(開始時に新snapshotが使われるだけ)
- `npm test` / `npm run typecheck` 緑。

## 5. 文書

SPECS/ANTIPATTERNS変更禁止。最終報告にS11系更新案を含める。
