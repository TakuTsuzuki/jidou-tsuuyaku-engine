---
id: engine/runlog-speaker-embed-lifecycle-2026-09-02
type: review
status: active
tags: [stt, e2e]
updated: 2026-09-02
---

# RUNLOG — speaker embedding helper lifecycle focused監査

> **役割**: `speaker-embed-helper`がtest/main終了後に孤児化・CPU消費した事象について、
> K0/K2/K5で親子process lifecycleだけを監査・修正した証跡。現行仕様は
> [SPECS S59](../SPECS.md#s59-speaker-embedding-helperの親子lifecycle)、事故類型は
> [AP-62](../ANTIPATTERNS.md#ap-62)を正とする。

## AuditPlan / K0

- **mode / subject**: focused。baseline engine
  `3814e8fab39887c8404073defb2ae348b5b4cd64`、repo内worktree
  `.worktrees/speaker-helper-lifecycle`、branch `codex/speaker-helper-lifecycle`、
  macOS arm64、Node `v20.19.3`、2026-09-02 JST。
- **decision**: helper生成→ready/request timeout→retry→Listen close→app/test host終了のchainが、
  exact childを有界に回収し、古い世代を残さないか。該当classだけを最小修正する。
- **loss / gate**: main/test host終了後に埋め込みchildがPPID 1・CPU稼働で残る、または
  timeout retryが旧child生存中に新childを作るならfocused FAIL。
- **authority / exclusions**: source/test/docsと使い捨てlocal child fixtureだけを変更・実行。
  Personal PID 48212、production、音声/STT品質、UI、課金、配布artifactには触れない。
- **evidence limitation**: freeze時点の`ps`ではspeaker helperは0本。過去10本のexact process bytesは
  既に終了済みで再採取不能なため、その本数・9日間という履歴はcoordinator観測として扱い、
  根因判定は現code chainと同failure familyの実process RED fixtureに限定した。

## K2 — entrypointからterminalまで

| edge | baseline | candidate |
|---|---|---|
| request/startup timeout | `child`参照を先にnull化しSIGTERM 1回 | exact childをownerが保持し、stdin EOF→TERM→100ms deadline→KILL→exit/close確認 |
| retry | SIGTERM送信直後に次childをspawn可能 | 旧childのexit/close確認後だけ次世代をspawn |
| native compute | sherpa同期`compute()`がstdin/SIGTERMと同じJS threadを占有 | computeをworker threadへ隔離し、protocol親はEOF/SIGTERMを常時処理 |
| Listen / app quit | `close()`はfire-and-forget | `close()`/`stopTrackedSessions()`をawaitし、8秒quit guard内で回収完了を待つ |
| parent/test host消失 | stdin EOFの明示terminalなし | ready後EOFは即終了、startup中EOFも250ms上限で終了 |
| failure effect | final待ち/話者分離失敗 | 従来どおり`S?`へ縮退し、STT/翻訳は継続 |

### 根因

1. `EmbedClient.stopChild()`がowner参照を捨ててからSIGTERMを送信し、終了確認を持たなかった。
2. startup/request timeoutのretryが旧childのexitより先に起動できたため、応答しない世代が
   clientの到達可能集合から外れた。
3. helperは同期native computeとsignal/EOFを同じthreadで処理し、CPU-bound call中は
   cleanup eventを受理できなかった。stdin EOF自体にもterminal handlerが無かった。

### CORE-0 同クラス列挙

- `EmbedClient`のstartup timeout、request timeout、明示close、Listen close、will-quitを同じ
  owner fenceへ統合した。
- `calibrate-diarize`と`diarize-real-check`も同じclient closeをawaitするようにした。
- helper managerの他sessionは各実装が既存の同期stop/abortを持ち、本事故のsherpa同期native
  computeを共有しないため変更しない。whisper-serverはport/channel登録簿を持つ別ownership class。

## K5 — RED / GREEN / oracle challenge

初期RED（fixture childはtest自身がPIDを記録し、afterEachがそのPIDだけを回収）:

```text
npx vitest run tests/speakerEmbedLifecycle.test.ts
Test Files 1 failed (1)
Tests 3 failed (3)
```

- SIGTERMを無視するstartup fixture: retry後も2 childが生存しtimeout。
- fake native `compute()`を10秒busyにした実helper: stdin EOF後1秒以内に終了せずtimeout。
- 正常応答fixture: `close()`後も生存しtimeout。

restored candidate:

```text
npx vitest run tests/speakerEmbedLifecycle.test.ts tests/speakerEmbedResolution.test.ts \
  tests/helperProcesses.test.ts tests/diarizingStt.test.ts
Test Files 4 passed (4)
Tests 38 passed (38)
```

retry fixtureは2世代目の起動時に1世代目PIDへsignal 0を行い、生存ならoverlap markerを作る。
candidateはmarker 0かつ全fixture PID終了で、単なる「最後にまとめてkill」ではないことを確認した。
正常embedding `[0.25, 0.75]`も維持し、always-fail修正でないことを確認した。

## 再検証とbounded verdict

| 検証 | 結果 |
|---|---|
| focused 4 files | 38/38 PASS |
| `npm run typecheck` | PASS |
| `npm run check:docs` | PASS（既存reachability warning 24件） |
| `git diff --check` | PASS |
| full `npm test` | 189 files PASS、1791 tests PASS、14 failed、2 skipped |

fullの13件はisolated worktreeにserver/drivers/model/native artifactが無い、sandboxのUnix socket、
local port制限であり、本変更path外。残る`commercialAdmission` 1件は未変更renderer testの
期待`unavailable`に対し`login-required`で、本変更と共通file/entrypoint 0の既存別findingとして
統合ownerへ返す。

**focused verdict: PASS。** timeout/retry、正常close、親EOFの3 failure familyで孤児化を閉じた。
これはspeaker embedding lifecycleだけの判定で、製品全体のcrashゼロやrelease readinessは主張しない。
