# T114: 音声ルート状態機械の観測ベース再同期

**発行**: PM(Claude) 2026-08-26 / **実装**: Codex CLI(`gpt-5.6-sol`) / **wave**: [T113](T113-ssot-refactor-wave.md)

## 0. なぜ(CORE-0b)

`AudioRouteManager`は「既定入力がいまどちらか」の正を(a)キャッシュ`current`、(b)CoreAudio実状態、
(c)audio-state.json の3つ持ち、**失敗経路で(a)だけが独走する**:

- `off()`失敗をcatchで握りつぶし`current='real'`を確定(audioRoute.ts:110-115)。
  `apply()`冒頭の合流`desired===current`(:82)により以後のexitが全てno-op。
  コメント「次のexitで再試行される」は偽。
- `on()`タイムアウト時、下層execFileは走り続け遅延完了し得るが、`current='real'`のまま
  ドリフト監視も張られない(:100-106)。

結果: **既定入力が仮想マイク(無音)のまま固着し、会議まるごと相手に何も届かない**。
on側は「検証+再適用+ドリフト監視」の三段構えがあるのにoff側は検証結果を捨てる非対称(CORE-0)。

## 1. 対象ファイル(これ以外を変更しない)

| 種別 | パス |
|---|---|
| 変更 | `src/main/speak/audioRoute.ts` |
| 変更可 | `src/main/audioSetup.ts`(off側の検証結果を返す形が必要な場合のみ最小変更) |
| テスト | `tests/audioRoute*.test.ts`(既存があれば追記、無ければ新規) |

## 2. 仕様ID / 関連CORE / 関連AP

S6-8(v4/v5・本ファイル冒頭コメントの経緯が正)/ R10(戻れない経路の禁止)。
CORE-3(既定デバイスを変更しない=idleで必ず復元)/ CORE-0(offにもonと同じ検証クラスを適用)。
AP: 本件はANTIPATTERNS新規候補(PMが統合時に追記)。

## 3. 設計指示

1. `current`に第3状態`'unknown'`を導入する(または同等の「観測が必要」フラグ)。
   - `off()`が失敗またはタイムアウトしたら`current='unknown'`。
   - `on()`がタイムアウトしたら`current='unknown'`(遅延完了と乖離し得るため)。
2. `apply()`の合流判定は`current==='unknown'`のとき**必ず実観測**(`ops.isVmicNow()`)から
   currentを再同期してから行う。観測自体が失敗したら合流せず操作を実行する(fail-safe側)。
3. `releaseAll()`(アプリ終了時)は`current`によらず必ず`off()`を試みる(合流でno-op化させない)。
4. desired-state方式・直列チェーン・デバイス操作回数の最小化(`deviceOps`)という既存設計は壊さない。
   正常系(off成功/on成功)の`deviceOps`回数が増えないこと。

## 4. 受け入れ条件

- 新規テスト(describeにS6-8): 監査シナリオの再現red→green
  1. `off()`が1回throw→次の`exit()`で`off()`が**再実行される**(旧実装はno-op)
  2. `on()`がタイムアウト→遅延して実状態がvmicになった場合、次の`exit()`が実観測から復元する
  3. `releaseAll()`は`current==='real'`でも`off()`を発行する
  4. 正常系: enter→exit→enterの`deviceOps`が旧実装と同回数(合流最適化の非退行)
  5. ドリフト監視の既存テストが緑のまま
- `npm test` / `npm run typecheck` 緑。
- 音声経路変更のためPMが統合ブランチで`npm run test:e2e`を実施(あなたはユニットまで)。

## 5. 文書

SPECS/ANTIPATTERNSは変更しない。最終報告に「S6-8(v6)として提案する仕様文」と
「ANTIPATTERNS追記案(症状: 復元失敗後にマイク無音固着)」を含める。
