---
id: engine/runlog-process-lifecycle-2026-09-01
type: review
status: active
tags: [release, security, e2e]
updated: 2026-09-01
---

# RUNLOG — process lifecycle / crash切分け

> **役割**: 「アプリが頻繁にクラッシュする」という申告を、実配布main、renderer、native helper、
> test host、正常終了へ分離したfocused監査と、S57の最小観測実装の証跡。
> 現行挙動の正は[S57](../SPECS.md)とする。

## AuditPlan

- **mode / decision**: focused K0/K2/K5/K6。実配布macOS appの直近異常終了signatureを確認し、
  証拠がなければ推測修正をせず、次回再現を一意分類できない観測ギャップだけを閉じる。
- **frozen subject**: `/Applications/自動通訳くん.app`、bundle
  `com.takutsuzuki.jido-tsuyaku-kun`、macOS 26.4、2026-09-01、candidate開始HEAD
  `f766764f86c06929c87cdae8aaff5f56b0b6c484`。
- **scope**: DiagnosticReports、bundle/PID限定unified log、main/renderer/GPU/network/native helper、
  single-instanceとQuit AppleEvent。音声・書き起こし・会議本文・URL・credentialは読取/保存しない。
- **forbidden effects**: installed app終了、production、purchase、DB、provider、署名artifact、UI candidate外の変更。
- **hard gate**: 製品mainの再現可能なcrash signatureがあればS4。test host/正常Quitを製品crashへ誤帰属しない。
- **stop condition**: 直近reportsと稼働PIDを分類し、必要ならclosed-schema journalのRED→GREENまで。

## K0/K2 observed facts

- 実配布main PID `26329`は2026-09-01 17:29:30から観測時点まで73分超生存し、renderer/GPU/network/
  `fn-listener`も生存。main unified log 574件のError 4件はAppKit state restoration、task-port、
  `FSFindFolder -43`で、renderer/helper Errorは0件だった。
- 過去30日の`~/Library/Logs/DiagnosticReports`に実配布bundle IDの`.ips`は0件。
- 2026-09-01 17:52:31 / 18:37:29 / 18:37:37と8月31日22:43:57の`Electron*.ips`は、すべて
  bundle `com.github.Electron`、parent `node`、responsible `ChatGPT`、coalition `com.openai.codex`、
  Team ID空。起動約0.25秒でAppKit `_RegisterApplication`中にSIGABRTしたUI test hostである。
- 実配布PID `48695`は15:13から17:26まで稼働し、17:26:48に`osascript`から`aevt,quit`を受信して
  exit handlerへ入った正常終了。PID `26352`は既存PID `26329`のsingle-instance lockにより約0.26秒で終了。
- Retired `whisper-server` 4件のうち8月30日の3件はClaude/Codex配下のrelease-build試験で、
  `libwhisper.1.dylib`不在のDYLD起動失敗。8月26日の1件は開発helperが親終了後も残り、
  Metal resource解放中`ggml_abort`したもの。現行installed appとのprocess/time相関はない。

**判定**: この観測範囲に実配布製品のcrash signatureはない。一般的なcrash fixは正当化しない。
一方、mainのSIGKILLやOS終了は`.ips`もconsole終端も残さないため、run単位の永続観測不足は確認できた。

## S57 implementation

- `ProcessLifecycleJournal`をPersonal/Commercial共通mainへ追加。primary lock取得後に非同期で開始し、
  app ready/window show/expected quit/clean close、renderer/child termination、unresponsive、main last-resortを
  UUID run IDへ束縛する。
- `process-lifecycle-active.json`をatomic publishし、正常cleanup完了だけが自run markerを削除する。
  crash/SIGKILL/cleanup timeoutで残ったmarkerは次回startが`previous-run-unclean`へ変換する。
- `process-lifecycle.ndjson` + `.1.ndjson`の256KiB×2本、0600。writerはasync serial、書込失敗effect 0。
- error message/stack、argv/env、service name、URL、音声/書き起こし/provider/renderer payloadをschemaから除外。
  secret-bearing errorと余剰child fieldがraw logへ出ないnegative oracleを置いた。

## RED / GREEN evidence

- RED 1: `tests/lifecycleJournal.test.ts`追加時、module不在でsuite RED。
- RED 2: writer実装後、composition rootのrequired terminal 10点未配線で1/6 RED。
- GREEN: `lifecycleJournal.test.ts` + `ipcSend.test.ts` + `quitGuard.test.ts` +
  `mainProcessHardening.test.ts` = 4 files / 28 tests PASS。
- GREEN: Node `20.19.3` TypeScript `--noEmit` PASS。
- K5 negative/restored: secret-bearing Error message/URL/疑似token/任意Error名と、破損markerの余剰fieldを
  入力してもclosed value以外は保存0。unclean markerを次runで検出、clean close後は誤検出0、
  200 eventでbackup 1本だけ、書込不能pathでもreject/throw 0。

## Limitation / next evidence

このcommitはsource candidateであり、現在`/Applications`に入っている署名済みappには未包含。
次のCommercial/Personal artifact build後にFinder起動→正常終了→再起動で`previous-run-unclean=0`、
使い捨てcopyの強制終了→再起動で同event=1を実物検証する。常設ログへ本文fieldを追加しない。
