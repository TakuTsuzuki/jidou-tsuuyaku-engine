# T119: 対応言語集合のカタログ導出とSTT言語正規化の境界一元化

**発行**: PM(Claude) 2026-08-26 / **実装**: Codex CLI(`gpt-5.6-sol`) / **wave**: [T113](T113-ssot-refactor-wave.md)

## 0. なぜ(CORE-0b)

「この言語のSTT結果を受け入れられるか」の正が2箇所にあり食い違う:

- `Lang`型・UI・生成カタログ(`shared/generated/languageCapabilities.ts`)=**12言語**
- `shared/langs.ts:13-36`の`isSupportedLang`/`normalizeLang`=**手書き4言語**(ja/en/zh/ko)

es等を選ぶと`gateSttEvent`が`normalizeLang('es')=undefined`→meチャンネルの自分発話finalを全滅させ、
「相手だけ字幕が出る」非対称になる。さらに正規化の適用点がプロバイダごとに違う:
whisperは事前正規化(whisperClient.ts:47)、OpenAI STTは未正規化のままemit(openaiSpeech.ts:202)。
逐次通訳ゲート`acceptInterpreterUtterance`(micRouting.ts:145-150)は**生文字列比較**で、
クラウドSTTが地域付きコード等を返した瞬間に自分の発話を黙って破棄する。

**前提**: T105(57言語catalog基盤)は未実装。本タスクはT105を先取りせず、
「集合の導出点を1つにする」ことだけを行う(T105実装時に導出元がそのまま差し替わる形)。

## 1. 対象ファイル(これ以外を変更しない)

| 種別 | パス |
|---|---|
| 変更 | `src/shared/langs.ts`(集合をカタログ由来へ。`inferSupportedLang`等のスクリプト推定は現状維持) |
| 変更 | `src/main/pipeline/stt/openaiSpeech.ts`(event mapperで正規化を適用) |
| 変更可 | `src/main/pipeline/stt/whisperClient.ts`(正規化の場所をmapper境界に揃える) |
| 変更 | `src/shared/micRouting.ts`の`acceptInterpreterUtterance`**のみ**(正規化してから比較)。同ファイルの`forceResumeLimitMs`/`pauseStart`/`routeMicFrame`はT120の領分、変更禁止 |
| テスト | `tests/langs*.test.ts` / `tests/micRouting*.test.ts` / STT mapper系テスト |

## 2. 仕様ID / 関連CORE / 関連AP

S1-4(正規化)/ S1-6(受け入れ言語型ガード)/ S1-8(v2)(ゲート一元化)/ R23・CORE-5(言語ペア非依存)/
CORE-4(STT要求language必須の規約は不変)/ CORE-2(破棄判定は`gateSttEvent`だけ、の規律を壊さない)。

## 3. 設計指示

1. 受け入れ言語集合は`shared/generated/languageCapabilities.ts`のwire言語集合
   (`PRODUCT_TO_WIRE_V1`の値集合等、生成物内の適切なexport)から**導出**する。
   手書き列挙(`'ja'|'en'|'zh'|'ko'`)を削除。`normalizeLang`の英語名エイリアス
   (japanese/chinese/mandarin等)は12言語分へ拡張する(whisperの言語名出力を確認して網羅)。
2. **SttEventの`lang`契約を「正規化済み or undefined」に固定**する。正規化はprovider境界
   (whisperClient / OpenAiSttEventMapper)で1回だけ適用し、下流(`gateSttEvent`、
   `acceptInterpreterUtterance`)は正規化を前提にする。`acceptInterpreterUtterance`は
   生比較をやめ、undefined許容+正規化済み比較にする。
3. `unambiguousScriptLang`/`inferSupportedLang`のスクリプト推定は4言語のままでよい
   (推定できない言語はundefinedを返す=既存挙動)。ただし集合との重複列挙は避ける。

## 4. 受け入れ条件

- 新規テスト(describeにS1-4/S1-6/S1-8):
  1. `Lang`型の12言語すべてが`isSupportedLang`でtrue(red→green)
  2. myLang='es'でme finalがdropされない(gateSttEvent通過)(red→green)
  3. STTが`'japanese'`/地域付きコードを返しても逐次通訳ゲートが自分の発話を破棄しない(red→green)
  4. whisper経路とOpenAI経路で同じ生lang入力に対しゲート結果が一致する(エンジン差の排除)
  5. zh含む非既定ペア(CORE-5)
- 既存テスト全緑。`npm test` / `npm run typecheck` 緑。

## 5. 文書

SPECS/ANTIPATTERNS変更禁止。最終報告にS1系の仕様文更新案を含める。
