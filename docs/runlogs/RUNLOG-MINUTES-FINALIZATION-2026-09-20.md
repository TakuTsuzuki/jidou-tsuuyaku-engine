---
id: engine/runlog-minutes-finalization-2026-09-20
type: review
status: active
tags: [minutes, apple, language, corpus]
updated: 2026-09-20
---

# RUNLOG 停止後の議事録が毎回「未完了」になる経路(2026-09-20)

対象gate: [HANDOVER §1 「Live議事録の有用性」](../HANDOVER.md)。
関連: [AP-105](../ANTIPATTERNS.md#ap-105) / [S49-5(v2) / S49-6 / S49-7](../SPECS.md) /
前回の観測 [RUNLOG-KANARY-LIVE-STT-GAP](RUNLOG-KANARY-LIVE-STT-GAP-2026-09-04.md)。

## 1. 出発点(再現済みの事実)

実アプリ約3分replayの記録([recorded-meeting-XQRvjb](../../test-results/runtime-audio/recorded-meeting-XQRvjb.json))は
`failure=minutes-incomplete` / 38確定segment中12への参照 / 無効参照0 /
`sourceUnavailable`・`editorialIncomplete`=true。停止自体は131msで`lastMeetingOutcome=complete`、
議事録待ちは86.1秒で、S49-5の予算300秒は使い切っていない。**予算切れではない**。

## 2. 原因

### 原因A: 端末内の言語判定を全対応言語で行っていた(S49-6)

端末内議事録は指定言語以外の生成proseだけをApple翻訳laneで修復する。原文言語を断定できないため
`source=auto`で出し、helperのNLLanguageRecognizerへ**全対応言語12件**を候補として渡していた。

本日 macOS 26.4 の実helper(`vendor/bin/translate-apple`)で再現した:

| 入力(議事録の見出し相当) | 候補=全12言語 | 候補={ja,en} |
|---|---|---|
| `Test corpus` | `fr`と判定 → `fr:ja`は`supported`(未導入) → `not-installed` | `en` → 翻訳成功 |
| `Model install` | 別言語と判定 → 誤訳 | `en` → 翻訳成功 |
| 他18見出し | `en` | `en` |

`translate-apple probe`の実測(この端末): `en:ja`/`id:ja`/`vi:ja`=`installed`、
`fr:ja`/`de:ja`/`es:ja`/`pt-BR:ja`=`supported`(未導入)。
`not-installed`は`retryable=false`なので修復は1回で失敗し、`repairMinutesProse`は**そのfieldを削除**する。
title/summaryが消えたsectionは`readSections`の採用条件を満たさず捨てられ、**要約済みだった根拠が
「未要約の発言」へ移る**(=`sourceUnavailable`)。同じ失敗が`incompleteEvidenceIds`にもなり
「最終整理は一部未完了です」が出る(=`editorialIncomplete`)。**1原因で2つの失敗classが立つ**。

実地の裏付け(2026-09-11の診断): [native-cause.json](../../test-results/runtime-audio/minutes-structural-20260911/native-cause.json)は
同じ英語入力の判定が`id`(p=0.38)・`fr`(p=0.45)へ落ちた行を持ち、いずれも`pairReadiness=supported`。
[repair-cause.json](../../test-results/runtime-audio/minutes-structural-20260911/repair-cause.json)は
`sourceMissing=true`の要求が2回とも`provider-error`で、明示`en`の対照だけが`completed`。

### 原因B: 要約済み発言の言い直しを「未要約」と数えていた(S49-7)

原因Aを直した後も、同じコーパスのreplayは`minutes-incomplete`のままだった。残っていたのは
**主題を3語で言い直した1発言**で、直前に要約済みの長い発言へ語句がそのまま含まれている
(この繰り返しは端末内FMが引用する回と引用しない回があり、run間で揺れる)。
36/37発言を要約した議事録全体が、この1件で「未完了」になっていた。

## 3. 対処(構造)

| 変更 | 内容 |
|---|---|
| `src/shared/translationSourceCandidates.ts`(新規) | `boundedSourceCandidates`: 「その文が取りうる言語」へ判定候補を限定する純関数。targetは残し、絞れなければ`null`=従来の全対応言語。1言語への決め打ちはしない(R23/CORE-5) |
| `src/main/pipeline/translate/Translator.ts` | `TranslateRequest.sourceCandidates` |
| `src/main/pipeline/translate/appleMt.ts` | `auto`要求のcandidatesを上記で限定 |
| `src/main/pipeline/minutes/MinutesLanguageRepair.ts` | 修復要求へ候補を透過 |
| `src/main/pipeline/minutes/DetailedMinutesGenerator.ts` | `DetailedEvidence.lang`(STT確定言語)+`evidenceSourceCandidates`。言い直しを元の議題の根拠へ戻す |
| `src/main/pipeline/minutes/LocalMinutesFinalizer.ts` | 最終編集の修復にも同じ候補 |
| `src/shared/liveMinutes.ts` | `minutesTextRestates`(句読点・大小・全半角を無視した包含のみ) |
| `src/main/listen.ts` | 移行互換の相手`auto`の字幕翻訳にも会議の言語ペアを候補として渡す(CORE-0: 同性質の箇所は2つだけで、両方直した) |

**予算は1msも動かしていない**。S49-5の300秒は据え置きで、実測の所要は62〜82秒。

## 4. replay(前/後)

実アプリ全体のreplay(`recorded-meeting-performance.ts`)は packaged app・RAM volume・実system tap・
物理マイクを占有するため本セッションでは実行していない(他セッションがアプリとマイクを保持)。
代わりに**同じ製品コードの議事録段**を同じ保管録音へ通す
`scripts/e2e/minutes-finalization-replay.ts`(実Apple SpeechAnalyzer → DetailedMinutesGenerator →
LocalMinutesFinalizer → 実Apple MT修復lane)を使い、判定は録音harnessと同じ`assessRecordedMinutes`を共有した。
録音は実地失敗と同一の`silent-near-end.remote.wav`
(sha256 `668c5877fda74983eb80ec178890b9b017b4a51ed4f1e01cb9af8215dbc18e65`)、確定37発言、出力言語`ja`。

```
source ../.local-audio-corpus/owner-release.env
npx tsx scripts/e2e/minutes-finalization-replay.ts before|after
```

| run | incomplete | sourceUnavailable | editorialIncomplete | citedFinal/finalSegment | unavailableSource | 議事録所要 |
|---|---|---|---|---|---|---|
| before-1 | **true** | true | false | 16/37 | 1 | 70.1s |
| before-2 | **true** | true | false | 16/37 | 1 | 73.9s |
| before-3 | **true** | false | **true** | 5/37 | 0 | 82.4s |
| before-4 | **true** | true | false | 16/37 | 1 | 78.1s |
| after-1 | false | false | false | 15/37 | 0 | 62.3s |
| after-2 | false | false | false | 15/37 | 0 | 63.8s |
| after-3 | false | false | false | 15/37 | 0 | 62.3s |
| after-4 | false | false | false | 15/37 | 0 | 63.2s |

同じrunnerで採った前後1本ずつを成果物として残した
([before](../../test-results/runtime-audio/minutes-finalization-before.json) /
[after](../../test-results/runtime-audio/minutes-finalization-after.json))。
afterは`unavailableSourceCount=0`・`incompleteEvidenceCount=0`・`invalidReferenceCount=0`で、
末尾5発言のうち1件が`<!-- sources -->`で直接引用され、末尾区間の根拠はすべて議題側に載っている
(beforeの16件中1件は「未要約の発言」section由来の参照で、要約への参照ではない)。

**この表の限界**: 端末内FMの応答は非決定的で、beforeも稀に完了する(本日の予備runで1/5が完了)。
n=4の前後比較であり、実アプリ全体replay・60分運転・意味品質の資格ではない。
`recorded-meeting-performance.ts`の再走はアプリとマイクが空いた時点でOWNER/次セッションが実施する。

## 5. 検査

- `tests/minutesRepairSourceLanguage.test.ts`(8件): 候補限定の純関数 / appleMtがnativeへ渡すcandidates /
  修復配線 / 実NLLanguageRecognizerで「全候補では誤判定が出る・限定すると0件」/ 保存議事録に未要約通知と
  「最終整理は一部未完了」が出ないこと(非既定ペア`zh`)
- `tests/minutesCoverageRestatement.test.ts`(3件): 言い直し判定の純関数 / 言い直しを議題の根拠へ戻す /
  別話者の同文は未要約のまま残す
- 修正を1行ずつ外したRED確認: 候補限定を外すと`minutesRepairSourceLanguage`の4件、
  言い直し規則を外すと`minutesCoverageRestatement`の1件が落ちる
- `npm run -s typecheck` PASS / 議事録・翻訳関連の既存15ファイル PASS

## 6. 残(OPEN)

- 実アプリ全体replay(`recorded-meeting-performance.ts`)の再走。字幕・CPU・UI・停止処理まで含む判定は未取得
- 端末内FMが短い言い換えを引用しない揺れ自体は残る(通知の定義を直しただけで、被覆率は上げていない)
- 会議の言語ペア自体がその端末で未導入の場合(例: 自分`ja`・相手`fr`で`fr:ja`未導入)、修復は正しく
  `not-installed`で失敗する。Settingsの明示prepareへ誘導する導線は別件
