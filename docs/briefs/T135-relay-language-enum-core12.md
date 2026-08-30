# T135 — translation_result言語validatorのCore12整合(J-7、CORE-5)

## 背景(監査所見J-7)

`src/main/commercial/relay/protocol.ts` の `translation_result` は型(:363)もvalidator(:469)も
`'ja' | 'en' | 'zh'` ハードコード。一方 `buildStartSessionRequest` はCore12全言語
(`src/shared/generated/languageCapabilities.ts`)を送出でき、server側の新契約
(RelayLanguageV1)はtranslation_resultに12言語を許容する。Core12 relay解禁後、ko等の会議で
最初の訳文到着と同時に `protocol_error` → `protocolFailure()` でクライアント恒久停止
(client.ts:293-299)、しかもprotocol_errorは非リトライ(coordinator.ts:602-607)。
現時点ではrelay capability全suspendedのため実害ゼロだが、解禁時に確実に発火する地雷。

## 対象ファイル(これ以外の変更禁止)

- `src/main/commercial/relay/protocol.ts`
- 必要なら型の共有元(`src/shared/` の生成物は**編集禁止**。生成物から導出して使う)
- テスト(`tests/` 配下、既存relay系テストの拡張可)

## 関連CORE / AP / 仕様

- CORE-5(特定言語ペアのハードコード禁止。R23)
- T127(relay wire guard)の設計と整合させる: wire→製品変換は単一adapter、validatorは
  契約の言語集合を正とする

## 実装要求

1. `translation_result.language` の型とvalidatorを、生成済み言語能力
   (`src/shared/generated/languageCapabilities.ts` のrelay wire言語集合)から導出する。
   ハードコード列挙を残さない。`auto` の扱いはstart_session送出側の既存慣例と契約
   (RelayLanguageV1)に合わせる。
2. 集合の導出はモジュールロード時に1回で計算し、validatorのホットパスをSet参照にする。
3. 他イベントに同型のハードコード言語列挙が残っていないか protocol.ts 内を確認し、
   あれば同時に直す(CORE-0)。対象外ファイルに波及する場合は直さず報告に書く。

## 受け入れ条件(TDD)

1. unit: ko / zh を含む非既定言語のtranslation_resultがvalidatorを通過する
   (現行コードで失敗するテストを先に書く)
2. unit: 未知言語(例: 'xx')は拒否される
3. 既存relay系テスト(relay.test.ts ほか)が全緑のまま
4. `npm run typecheck` / `npm test` 全緑(worktree既知環境失敗3件を除く)
5. コミットは対象ファイルのみ明示add。push禁止。docs変更禁止
