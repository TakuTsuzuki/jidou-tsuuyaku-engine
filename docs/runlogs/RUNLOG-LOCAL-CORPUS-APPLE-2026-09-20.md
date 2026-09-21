---
id: engine/runlog-local-corpus-apple-2026-09-20
type: review
status: active
tags: [audio, stt, translate, release, security]
updated: 2026-09-20
---

# 実測記録 2026-09-20 — OWNERローカルコーパスのApple経路資格判定(S63-6)

> **役割**: 配布buildを止めていた `apple_owner_corpus_qualification_pending` を、
> 現行の製品Apple経路(実AEC → 実Apple SpeechAnalyzer → 実Apple Translation)の
> 実測に置き換えた記録。仕様は [SPECS S63-6](../SPECS.md)、要求は [R27](../REQUIREMENTS.md)、
> コーパスの権限と系譜の正本は [root LOCAL-AUDIO-CORPUS監査](../../../docs/audits/LOCAL-AUDIO-CORPUS-2026-09-03.md)。
> **更新条件**: baselineを更新したとき、gateの判定項目を増減したとき、コーパスを変えたとき。

## 0. 何が変わったか

| 変更前(2026-09-11〜) | 変更後(本記録) |
|---|---|
| `gate:local-corpus`は起動即`RED` / `apple_owner_corpus_qualification_pending`。旧Whisper runnerは現行STTを認定しないため意図的に据え置き | `gate:local-corpus`はApple runner(`scripts/apple-corpus-replay.ts`)を起動し、実コーパス2 scenarioを実時間replayして合否を出す。前提不在は`missing_*`、baseline不在は`apple_baseline_missing`、asset未導入は`apple_asset_not_installed`と、原因の分かるcodeでRED |
| 期待値はWhisper出力のdigest | Apple経路の期待値はmanifestの`appleBaseline`(具体言語・受理条件・digest)。Whisper側の期待値は`future:whisper:corpus`専用に残す |

Whisper runner(`local-corpus-replay.ts`)と`test:corpus:synthetic`は変更していない。
公開CIはこれまでどおりsyntheticだけを実行し、rawを持たない。

## 1. gateが測るもの

旧gateと同じ判定(件数、20ms/50ms再frameのbyte-exact、cadence drift、clock skew、
AEC入出力数、drop、STT final latency、翻訳latency、翻訳失敗、process leak、
legacy飽和sample、6つのcontent digest)に、Apple経路固有の2つを追加した。

- `remoteFinalizationLagMs` / `meFinalizationLagMs`: 最後のvolatile末尾をfinalが覆えなかった時間。
  Appleは自前endpointingなので「finalの取りこぼし」はVAD設定ではなくこの残差で測る。
- `meLeakWindows`: lane裁定(`gateSttEvent`→`LogArbiter`→cross-lane echo)を通過した**後**の
  採用me finalのうち、相手finalと時間整合し、かつ製品と同じ閾値でPCM相関した窓の数。
  本文一致を条件にしないので、「相手の英語を自分レーンが日本語として書き起こした」型の
  回り込みも捕まえる。期待値は常に0。

出力は`schemaVersion:2`で、status / reasonCode / manifest SHA-256 / helper 3本のSHA-256 /
locale readiness / scenarioごとの数値とdigestだけを持つ。転写・訳文はメモリ内の判定にしか使わず、
`contentFieldsEmitted:0` / `externalTransmissions:0`。証跡は`test-results/local-corpus/`
(Git非追跡)へ置く。

## 2. baseline記録run(2026-09-20、`--record-baseline`)

helper: stt-apple `aa7c4b00…9e069` / translate-apple `0e1691d8…b576f` / audio-aec `08570ad0…312db`。
locale asset: `en-US` installed / `ja-JP` installed。相手レーンの言語は、同一音声を
`en-US`と`ja-JP`で流した件数比較(60秒で18 final/727文字 対 3 final/192文字)から`en`に固定した。

| scenario | 実測(本文なし) |
|---|---|
| silent-near-end | remote accepted/translated `37/37`、me accepted/translated `0/0`、me echo dropped `0`、me leak windows `0`、AEC `3581/3581`、drop/leak/翻訳失敗 `0`、STT final latency max `10962.6ms` / p50 `2611.4ms` / p95 `7662.6ms`、翻訳 max `140.9ms`、AEC処理 `4202.5ms`、cadence drift `8.29ms`、clock skew `0.28ms`、legacy飽和 `0`、finalization lag remote `310ms` / me `0ms` |
| double-talk | remote accepted/translated `6/6`、me accepted/translated `3/3`、me echo dropped `0`、me leak windows `0`、AEC `767/767`、drop/leak/翻訳失敗 `0`、STT final latency max `26507.8ms` / p50 `3042.0ms` / p95 `26507.8ms`、翻訳 max `425.5ms`、AEC処理 `744.5ms`、cadence drift `3.28ms`、clock skew `0.11ms`、legacy飽和 `55`、finalization lag remote/me `0ms` |

R27-5の意味条件は実測で成立している。silent-near-endは相手finalを37件残しつつ
自分レーンの採用0件(Whisper経路が必要とした`meVadAbsMinRms=500`のような下限なしで0件)、
double-talkは相手6件と真正me 3件の双方を保持した。AECの入出力はどちらも欠落0。

閾値は旧gateと同じ値(STT 30s / 翻訳 15s / AEC 30s / drift 500ms / skew 5ms / drop・leak・失敗 0)を
維持し、finalization lagだけ実測310msに対して2000msを上限に置いた。

## 3. 同じ入力の反復runで分かったこと(digest oracleの再設計)

baselineを1 run分のexact digestで固定して`gate:local-corpus`を回したところ、
**同一の音声・同一のhelperでも認識器の出力がrunごとに揺れた**。

| run | silent-near-end | double-talk | gateの判定 |
|---|---|---|---|
| 1(baseline記録) | remote 37 | remote 6 / me 3 | (記録のみ) |
| 2 | remote 37、remote転写digestが別値 | 6/3、digest一致 | RED `digest_mismatch_remoteTranscriptSha256` |
| 3 | 37、digestはrun 1と一致 | 6/3、**me転写digestが別値** | RED `digest_mismatch_meTranscriptSha256` |
| 4 | **remote 38**、digestは3個目の値 | 6/3、digest一致 | RED `digest_mismatch_remoteTranscriptSha256` |

揺れたのは確定の分割・語・件数(37/38)で、音声経路は完全に安定していた
(`aecInputSha256`・`meSttInputSha256`は全runでbyte-exactに同一、AEC入出力1:1、欠落0)。
自分レーンの採用0件(silent-near-end)と6/3(double-talk)、漏れ0も全runで不変だった。

**判断(CORE-0b)**: 旧gateのexact digest一致は「決定的な認識器(Whisper greedy / temp 0)」を
前提にした受理条件であり、その前提はApple SpeechAnalyzerでは成立しない。
allowlistを増やし続けるのは上限4個で破綻し、しかも「何件まで許すか」を根拠なく決めることになる。
そこでmanifestに`recognizerDigestPolicy`を導入し、本コーパスは`record-only`(証跡のみ)を宣言した。
**緩めていないもの**: 音声経路のdigest(AEC入力・me STT入力)は今もexact一致必須。
件数は`min/exact`に加えて上限(`maxRemoteAccepted`/`maxMeAccepted`)を置いた帯で判定する
(重複・ループ確定は捕まえる)。自分レーン漏れ0、欠落、cadence、clock skew、latency、
process leak、翻訳失敗0も従来どおり。観測済みdigestはallowlistとして残し、証跡に出力する。

## 3b. 採用runの結果(`npm run gate:local-corpus`、record-only policy)

record-only policyと件数帯を入れた状態で、証跡から本文とdigestを除いた要約(実出力のまま):

```json
{
  "status": "GREEN",
  "reasonCode": null,
  "engine": "apple-speechanalyzer-on-device",
  "manifestSha256": "c810fc44eb83cf8b68e28b78c7aa058be24b19e1c11fa94114b95dba1b79cd3f",
  "baselineRecordedAt": "2026-09-20",
  "apple": {
    "sttHelperSha256": "aa7c4b00a26a6507f5f521186d7d158acff2596f1b9841b95350662be349e069",
    "translateHelperSha256": "0e1691d8a10db974a0cbe2fd73aa5571d93b02852991130dbe3b226d3b0b576f",
    "aecHelperSha256": "08570ad05c9b4c81e51dfccf694d9f128c4cdce21408648d6272e298973312db",
    "assets": {
      "en-US": "installed",
      "ja-JP": "installed"
    }
  },
  "contentFieldsEmitted": 0,
  "externalTransmissions": 0,
  "scenarios": {
    "silent-near-end": {
      "status": "PASS",
      "failures": [],
      "metrics": {
        "remoteAccepted": 37,
        "meAccepted": 0,
        "meEchoDropped": 0,
        "meLeakWindows": 0,
        "remoteTranslations": 37,
        "meTranslations": 0,
        "aecInputFrames": 3581,
        "aecOutputFrames": 3581,
        "aecDroppedFrames": 0,
        "droppedFrames": 0,
        "processLeaks": 0,
        "translationFailures": 0,
        "maxSttFinalLatencyMs": 7526.451,
        "sttFinalLatencyP50Ms": 2544.355,
        "sttFinalLatencyP95Ms": 6914.786,
        "maxTranslationRequestLatencyMs": 143.142,
        "aecProcessingLatencyMs": 3616.628,
        "remoteFinalizationLagMs": 310,
        "meFinalizationLagMs": 0,
        "maxCadenceDriftMs": 3.672,
        "clockSkewMs": 0.254,
        "legacySaturatedSamples": 0,
        "remoteFrames": 8953,
        "meFrames": 3581,
        "reframe20Exact": true,
        "reframe50Exact": true
      }
    },
    "double-talk": {
      "status": "PASS",
      "failures": [],
      "metrics": {
        "remoteAccepted": 6,
        "meAccepted": 3,
        "meEchoDropped": 0,
        "meLeakWindows": 0,
        "remoteTranslations": 6,
        "meTranslations": 3,
        "aecInputFrames": 767,
        "aecOutputFrames": 767,
        "aecDroppedFrames": 0,
        "droppedFrames": 0,
        "processLeaks": 0,
        "translationFailures": 0,
        "maxSttFinalLatencyMs": 26427.898,
        "sttFinalLatencyP50Ms": 3090.991,
        "sttFinalLatencyP95Ms": 26427.898,
        "maxTranslationRequestLatencyMs": 365.531,
        "aecProcessingLatencyMs": 756.15,
        "remoteFinalizationLagMs": 0,
        "meFinalizationLagMs": 0,
        "maxCadenceDriftMs": 3.037,
        "clockSkewMs": 0.115,
        "legacySaturatedSamples": 55,
        "remoteFrames": 767,
        "meFrames": 1918,
        "reframe20Exact": true,
        "reframe50Exact": true
      }
    }
  }
}
```

exit 0 / `GREEN`。直後にもう1回(実装を固定した状態で)同じgateを回し、
silent-near-end `37/0`・double-talk `6/3`・leak 0・process leak 0・全scenario PASSで再度GREENだった
(STT final latency max はそれぞれ `7563.5ms` / `26489.3ms`)。
`Personal`配布buildのS63 gateはこのrunで通る。
完全な証跡(digestを含む)は`test-results/local-corpus/owner-release-latest.json`(Git非追跡)。

## 4. baselineであってverifiedでないもの

- **digestは「既知出力との同一性」**であって、認識・翻訳内容の正しさの証明ではない。
  初回runの出力をそのまま期待値にしている以上、意味品質はOWNERの目視が正本である。
- **目視確認の対象**(manifestの`ownerEyeball`と同じ): (1) silent-near-endの相手原文と訳が
  意味の通る英日か、(2) 同scenarioで自分レーンが0件のままか、(3) double-talkの自分レーン3件が
  自分の声だけで相手の再生音を含まないか。
- **認識器由来のdigestは合否に使っていない**(§3)。「同じ音声から同じ語が出ること」は
  この端末のApple経路では保証されない事実であり、gateはそれを主張しない。
  代わりに保証しているのは、音声経路のbyte-exact性、件数の帯、自分レーン漏れ0、欠落0、遅延上限である。
- **件数の上限(45 / 9・5)は実測(37〜38、6、3)へ余裕を持たせた値**で、統計的な根拠はない。
  観測が増えたら締める。
- **double-talkのSTT final latency 26.5秒**は上限30秒に近い。AEC・翻訳ではなくApple側の確定
  タイミングであり、実会議の字幕遅延とは別物(ここは保存音声の一括replay)。
- 本gateは相手言語`en`・自分言語`ja`の2 scenarioだけを認定する。他言語ペア・実機TCC・
  長時間soakへ外挿しない。

## 5. 再現手順

```bash
source ../.local-audio-corpus/owner-release.env   # OWNER端末のみ
npm run gate:local-corpus                         # 全scenario PASSでGREEN(exit 0)
```

`JIDO_LOCAL_APPLE_STT_BIN`未設定時は製品と同じ`vendor/bin/stt-apple`を使う。
baselineを取り直すときだけ`scripts/apple-corpus-replay.ts --record-baseline`を直接実行し、
出力digestをmanifestへ手で写す(gateがmanifestを書き換えて自分を合格させることはない)。
