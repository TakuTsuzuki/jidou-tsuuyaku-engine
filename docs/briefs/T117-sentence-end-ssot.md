# T117: 文末記号の単一定義(simul系の全角！？欠落の修復)

**発行**: PM(Claude) 2026-08-26 / **実装**: Codex CLI(`gpt-5.6-sol`) / **wave**: [T113](T113-ssot-refactor-wave.md)

## 0. なぜ(CORE-0b)

「文末記号」の定義が5箇所4種類に分散し、うちsimul系2箇所はバイト列検証で
`[。.!?!?]`=**半角`!?`が重複記載され、全角`！`(U+FF01)`？`(U+FF1F)が欠落**していることを確認済み
(全角を意図した打ち間違いと推定):

- `src/shared/simul/sentenceChunk.ts:10`(欠落)
- `src/main/pipeline/simul/IncrementalTranslator.ts:35`(欠落。コメントは「sentenceChunkと同じ集合」と宣言)
- `src/main/pipeline/translate/provisional.ts:17`(全角あり)— **T118の対象なので本タスクでは触らない**
- `src/shared/contextDigest.ts:18`(全角+全角ピリオド)
- `src/shared/playbackPosition.ts:47-59`(独自規則: ラテン`.!?`は直後空白時のみ)

実害: 訳文が「〜です！」「〜ですか？」で終わると同時通訳のdst昇格・TTS emitが次の「。」まで遅延する。

## 1. 対象ファイル(これ以外を変更しない)

| 種別 | パス |
|---|---|
| 新規 | `src/shared/sentenceEnd.ts`(文末記号の単一定義。定数+述語の純関数) |
| 変更 | `src/shared/simul/sentenceChunk.ts`(定義をimportへ置換+全角対応) |
| 変更 | `src/main/pipeline/simul/IncrementalTranslator.ts`(同上) |
| 変更 | `src/shared/contextDigest.ts`(同一集合をimport。全角ピリオド`．`は集合に含めて維持) |
| 変更禁止 | `src/main/pipeline/translate/provisional.ts`(T118の領分)/ `src/shared/playbackPosition.ts`(独自規則は仕様。importできる部分だけ任意) |
| テスト | `tests/sentenceChunk*.test.ts` ほか該当テストへ追記+新規`tests/sentenceEnd.test.ts` |

## 2. 仕様ID / 関連CORE / 関連AP

S16-3(TTSチャンク切り出し。保存則: emit+rest===入力)/ simulエンジンの該当節はSPECS.mdで実装前に確認。
CORE-0(5箇所→1定義)/ CORE-5(言語ペア非依存: テストはzh・koの終端記号も含める)。

## 3. 設計指示

1. `sentenceEnd.ts`は最小のAPI: 文末記号の文字集合(`。．.!?！？`)と
   `isSentenceEnd(char)`/`lastSentenceEndIndex(text)`程度。playbackPositionの
   「ラテン記号は直後空白時のみ」規則は**本モジュールに入れない**(用途が違う。コメントで参照だけ書く)。
2. sentenceChunk / IncrementalTranslator / contextDigest はローカル定義を削除しimportする。
   3者の挙動差は「全角！？が文末扱いになる」以外に出ないこと(既存テストが保証)。
3. 保存則(emit+rest===入力)を壊さない。

## 4. 受け入れ条件

- 新規テスト(describeにS16-3ほか):
  1. 「〜です！」で終わるpendingがsentenceChunkで即emitされる(red→green)
  2. IncrementalTranslatorの`completeSentences`相当が「〜ですか？」で昇格する(red→green)
  3. zhの「。」「！」、koの「?」で同様(CORE-5)
  4. 定義箇所がリポジトリ内で1つであること(grepベースの守りテスト:
     `[。.!?` を含む正規表現リテラルがsentenceEnd.ts以外に増えたらfail、は過剰なら省略可。
     少なくとも3ファイルがimportしていることをテストで固定)
- `npm test` / `npm run typecheck` 緑。

## 5. 文書

SPECS/ANTIPATTERNS変更禁止。最終報告にSPECSテスト列更新案とANTIPATTERNS追記案
(症状: 全角終端で同時通訳が遅延)を含める。
