# T115: 「実マイクはどれか」の解決アルゴリズム一本化

**発行**: PM(Claude) 2026-08-26 / **実装**: Codex CLI(`gpt-5.6-sol`) / **wave**: [T113](T113-ssot-refactor-wave.md)

## 0. なぜ(CORE-0b)

実マイクの解決が3実装あり、除外規則が食い違う:

| 実装 | 仮想マイク除外 | Teams Audio等の非物理除外 | deadNames除外 | realMicLabel優先 |
|---|---|---|---|---|
| `shared/micResolve.ts:42` `resolveCaptureDeviceName`(逐次・Listen取込) | あり | あり(`isNonPhysicalName`) | あり | あり |
| `speak.ts:527`付近 startLiveのインライン解決 | あり | **なし** | **なし** | なし |
| `audioPlan.ts:87` planInterpreterOffの復元フォールバック | あり | **なし** | なし | — |

Teams導入端末では**同時通訳だけ**「Microsoft Teams Audio」(非物理・無音)を取込元に選び得る。
復元フォールバックも既定入力を非物理デバイスへ戻し得る。修正はクラスに適用する(CORE-0)。

## 1. 対象ファイル(これ以外を変更しない)

| 種別 | パス |
|---|---|
| 変更 | `src/shared/micResolve.ts`(必要なら引数拡張。既存呼び出しの互換維持) |
| 変更 | `src/main/speak.ts`(startLiveのインライン解決を`resolveCaptureDeviceName`呼び出しへ置換) |
| 変更 | `src/main/audioPlan.ts`(復元フォールバックの候補選定を同関数 or 同じ純関数へ) |
| テスト | `tests/micResolve*.test.ts` / `tests/audioPlan*.test.ts`(既存に追記可) |

## 2. 仕様ID / 関連CORE / 関連AP

S7-18(デジタル無音デバイスのdeadNames)/ 逐次・同時の取込仕様はSPECS.mdの該当節を実装前に確認。
CORE-0(3実装→1実装)/ CORE-3(復元先の妥当性)。AP-13(名前解決の再発防止)と同型。

## 3. 設計指示

1. 解決の正は`resolveCaptureDeviceName`(shared純関数)只1つ。deadNames等の入力は呼び出し側
   (MicSessionController / speak)から渡す。speak側でdeadNamesが取得できない場合は空集合で呼ぶ
   (規則自体は同一関数を通す)。
2. `audioPlan.ts`の復元フォールバックは「既定入力の復元先として妥当な物理デバイス」を選ぶ用途。
   `resolveCaptureDeviceName`をそのまま使えないなら、**非物理除外・仮想マイク除外を共有する
   下位純関数**を切り出して両者が同じ述語を使う形にする(述語の重複定義は不可)。
3. 挙動変更は「これまで非物理デバイスを選んでいたケースで物理デバイスを選ぶ」方向のみ。
   物理デバイスが1つも無い場合の挙動(現行フォールバック)は変えない。

## 4. 受け入れ条件

- 新規テスト(describeにS7-18ほか該当ID):
  1. 列挙順で「Microsoft Teams Audio」が先にあるデバイス表で、live開始の取込元が実マイクになる(red→green)
  2. deadNames登録済みデバイスがliveの取込元に選ばれない
  3. 復元フォールバックが非物理デバイスを既定入力に選ばない
  4. 3経路(逐次/live/復元)に同一のデバイス表を与えると同じ除外判断になる(述語共有の検証)
- `npm test` / `npm run typecheck` 緑。音声経路のためPMがE2E(V1/V2/V5/V8)で受け入れ。

## 5. 文書

SPECS/ANTIPATTERNS変更禁止。最終報告にSPECSテスト列更新案とANTIPATTERNS追記案を含める。
