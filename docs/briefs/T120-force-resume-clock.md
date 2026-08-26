# T120: me取込停止クロックのフェーズ境界化と強制復帰の整合

**発行**: PM(Claude) 2026-08-26 / **実装**: Codex CLI(`gpt-5.6-sol`) / **wave**: [T113](T113-ssot-refactor-wave.md)

## 0. なぜ(CORE-0b)

me取込停止の起点クロック`myPausedSinceMs`は`pauseStart`(listen.ts / micRouting)の実装上
**recording→translating→speakingを跨いで持ち越される**(全フェーズで`toMe=false`のため)。
一方、強制復帰の上限`forceResumeLimitMs`(micRouting.ts:105-108)は**現在フェーズだけ**で引く
(recording=125s、translating/speaking=30s)。

結果: 録音開始から累計30秒を超えた状態でtranslating/speakingに入ると、次のタップフレームで
即座に強制復帰が誤発火する(例: 10秒録音+訳出+長めのTTSの通常運転)。誤発火時はlisten側の
`speakPhase`ミラーだけがidleへ倒れ(listen.ts:934-944)、SpeakController(真実)・
MicSessionControllerと3つの異なる世界観になる——「復帰しました」と告知するのに
実マイク取込は再開されず、既定入力も復元されない。

## 1. 対象ファイル(これ以外を変更しない)

| 種別 | パス |
|---|---|
| 変更 | `src/shared/micRouting.ts`の`pauseStart`/`forceResumeLimitMs`/`shouldForceResume`系**のみ**(`acceptInterpreterUtterance`はT119の領分、変更禁止) |
| 変更 | `src/main/listen.ts`の`setSpeakPhase`/強制復帰まわり(766-786, 934-944, 1984-1987付近) |
| 変更可 | `src/main/index.ts`(強制復帰→speak側復旧の配線が要る場合、コールバック注入の最小変更) |
| 変更禁止 | `src/main/speak.ts`本体の状態機械 |
| テスト | `tests/micRouting*.test.ts` / listen系テスト |

## 2. 仕様ID / 関連CORE / 関連AP

S7-8(フェーズ別強制復帰上限=T39で仕様化。SPECS.mdの該当行を実装前に必読)/ S7-4(振り分け規則)/
S17-8(v9)(live中は対象外)/ R10(戻れない経路)。CORE-0(ミラー独走はクラス問題)。

## 3. 設計指示

1. **停止クロックをフェーズ遷移ごとにリセット**する: `pauseStart`をフェーズ変化時に
   「paused継続でも新フェーズの開始時刻から再計測」とする(または「pause開始時点のフェーズ」を
   記録し、そのフェーズの上限で判定する。どちらでもよいが、コメントの前提
   「各フェーズの最大滞留時間より長く待つ」が全フェーズで成立する形にする)。
2. **強制復帰はミラーを倒すだけにしない**: 発火時に注入コールバック(例:`onForceResume`)を呼び、
   index.ts経由でSpeakControllerの復旧(cancel等の既存API)を要求する。listen内のミラー更新は
   従来どおりでよいが、speak側へ**必ず**伝わることを構造で保証する。speak側に新APIを足さない
   (既存のcancel/stop系で足りるはず。足りなければ停止して報告)。
3. live=Infinityの除外(S17-8)は不変。

## 4. 受け入れ条件

- 新規テスト(describeにS7-8):
  1. recording 35秒→translating遷移直後に強制復帰が**発火しない**(red→green。旧実装は即発火)
  2. translating単独で30秒超過したら発火する(既存保険の非退行)
  3. recordingは125秒まで発火しない(既存)
  4. 発火時にonForceResumeコールバックが呼ばれる(speak復旧の配線検証)
  5. live中は発火しない(S17-8非退行)
- `npm test` / `npm run typecheck` 緑。音声経路のためPMがE2Eで受け入れ。

## 5. 文書

SPECS/ANTIPATTERNS変更禁止。最終報告にS7-8仕様文の更新案を含める。
