# T118: 速報訳(ProvisionalTranslator)の複数ターゲット対応

**発行**: PM(Claude) 2026-08-26 / **実装**: Codex CLI(`gpt-5.6-sol`) / **wave**: [T113](T113-ssot-refactor-wave.md)

## 0. なぜ(CORE-0b)

呼び出し側(listen.ts:1295-1303)はターゲット言語ごとに`provisional.offer(id, target, ...)`するが、
受け側(`translate/provisional.ts:39-115`)は`Map<segmentId, SegmentState>`で
`SegmentState.target`が**初回offerの値で固定**され、2回目以降のofferは`latestText`しか更新しない。

実害: 併記ビューで2ターゲット必要な場合(例: 原文zh→ja訳+en訳)、**2番目のターゲットには
速報訳が一切出ない**(清書まで空欄)。会議中の言語変更後も旧targetで速報訳が出続ける。
エラーにならず黙って欠けるクラス。

## 1. 対象ファイル(これ以外を変更しない)

| 種別 | パス |
|---|---|
| 変更 | `src/main/pipeline/translate/provisional.ts` |
| 変更禁止 | `src/main/listen.ts`(offer呼び出しの署名を変えない。変えたくなったら停止して報告) |
| テスト | `tests/provisional*.test.ts`(既存に追記 or 新規) |

## 2. 仕様ID / 関連CORE / 関連AP

速報訳の仕様IDはprovisional.ts冒頭コメント/SPECS.mdで実装前に確認し、テストのdescribeに書く。
関連: S11-2(訳バックフィル)/ CORE-1(速報訳レーンが清書・通訳をブロックしない構造の維持)/
CORE-5(非既定ペアテスト必須)。

## 3. 設計指示

1. セグメント状態のキーを`${segmentId}:${target}`にする、または`SegmentState`にターゲット別の
   進行状態を持たせる。**「1セグメント×Nターゲット」が独立に速報訳を進行できる**ことが要件。
2. 会議中の言語変更(同一segmentIdに新targetのofferが来る)で、新targetの速報訳が開始され、
   旧targetの進行が新targetの結果を上書きしないこと。
3. レート制御・破棄規則(既存のスケジューリング)はターゲット単位に自然に拡張する。
   全体の同時実行数上限が既存と同じであること(ターゲットが増えても清書レーンを圧迫しない)。

## 4. 受け入れ条件

- 新規テスト(describeに該当仕様ID):
  1. 同一セグメントにtarget=ja、target=enを順にofferすると**両方**に速報訳が出る(red→green)
  2. zh原文→ja+en併記のケース(CORE-5)
  3. 言語変更後のofferで新targetの速報訳が出る
  4. 既存の単一ターゲット挙動(emitタイミング・破棄規則)の非退行
- `npm test` / `npm run typecheck` 緑。

## 5. 文書

SPECS/ANTIPATTERNS変更禁止。最終報告にSPECSテスト列更新案を含める。
