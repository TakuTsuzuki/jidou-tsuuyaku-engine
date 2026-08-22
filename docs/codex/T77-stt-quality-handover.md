# T77: STT品質(幻覚)の調査・改善 — 引き継ぎ

**宛先**: STT 品質を引き取る新スレッド。
**この文書の役割**: 立ち上がりに必要なものだけを1枚に。詳細は各リンク先が正。

## 最初に読む(この順に)

1. **[ANTIPATTERNS.md#ap-20](../ANTIPATTERNS.md#ap-20)** — Apple STT に音声ゲートが無く、
   こちらから無音を注ぎ続けている(**最有力の根因候補**)
2. **[ANTIPATTERNS.md#ap-14](../ANTIPATTERNS.md#ap-14)** — 幻覚は**両エンジンで出る**。
   実例ごとのチャンネル×エンジン対応表
3. **[ANTIPATTERNS.md#ap-06](../ANTIPATTERNS.md#ap-06)** — **whisper を消してはいけない理由**。
   自分ch は `language:'auto'` 固定で、Apple は locale 必須なので常に whisper を通る

この3つに根因候補・やってはいけないこと・前提が畳んである。**先に読めば遠回りしない**
(前任スレッドは切り分けの入口が分からず3時間を使った)。

## 切り分けの入口

**話者ラベルでエンジンが分かる。**

| ログの見え方 | チャンネル | エンジン |
|---|---|---|
| `me:` | 自分ch | **常に whisper**(auto固定) |
| `S1:` `S2:` `S?:` | 相手ch | 新profileは具体言語→**Apple**。旧autoはT104 migration/history読込だけ |

2026-08-11 の実測(全ログ集計):

```
12  stt engine=appleSpeech  lang=en    channel=remote
 7  stt engine=appleSpeech  lang=zh    channel=remote
19  stt engine=localWhisper lang=auto  channel=my
```

**「STTが悪い」で止めず、どちらのエンジンのどのチャンネルかまで落とすこと。**

## やってはいけないこと

| 禁止 | 理由 |
|---|---|
| **whisper を消す・Apple へ寄せる** | 自分ch は auto 固定で Apple が使えない。Apple 側でも幻覚は出ている([AP-06](../ANTIPATTERNS.md#ap-06) / [AP-14](../ANTIPATTERNS.md#ap-14)) |
| **S27-1 キープアライブを単純に削除する** | 「final が次の音声まで出ない」が再発する。SpeechAnalyzer は供給が止まると解析が進まない。必要なのは「有声時のみ供給+区間終端で明示 flush」への再設計 |
| **閾値を合成データで決める** | [AP-15](../ANTIPATTERNS.md#ap-15) の再来。合成音声で校正した閾値は実データで機能しなかった実績が複数ある |

## `isNoiseText` の同語反復フィルタ(未実装。最も安価な後段防御)

`src/shared/segmentMerge.ts` の `isNoiseText` が弾くのは Whisper 定型ノイズと
括弧囲みの効果音表記だけで、**同語反復は素通りする**(実装確認済み)。
**エンジン非依存**なので相手ch・自分ch を同時に守れる。
`gateSttEvent`(CORE-2 の単一チョークポイント)が既に全 final を通すので**追加の配線は要らない**。

**回帰テストの入力には実ログの実物を使うこと**(前任スレッドの引き継ぎ):

```
I, I, I, I, I, I, I, I, I stand this schedule    ← 相手ch / Apple
Oh, oh, oh, oh, oh, oh, oh, oh.                   ← 自分ch側のセッションで観測
```

**下限の確認にも実データが要る。** 正常な発話の反復(「はいはい」「そうそう」)を
落とさないことを同時に確かめること。

## S27章のテスト対応状況(観点E相当。2026-08-11 手作業で確認)

**機構で守られているのは 8行中4行だけ。**

| 仕様ID | 内容 | テスト列の記述 | 実態 |
|---|---|---|---|
| S27-1 | stt-apple ヘルパー(probe/run) | 実機スモーク+`apple-stt-smoke.ts` | ⚠️ **自動テストなし**(スクリプトは実在) |
| S27-2 | `resolveAppleLocale` | `appleSpeech.test.ts` | ✅ 3件 |
| S27-3 | `decideSttEngine` | `appleSpeech.test.ts` | ✅ 3件(**auto は常に whisper** を固定済み) |
| S27-4 | イベント変換・発話ID採番・NDJSON復元 | `appleSpeech.test.ts` | ✅ 5件 |
| S27-5 | **Apple失敗→whisper縮退(フェイルオープン)** | 「`AutoSelectStt`実装+実機」 | ❌ **テストが存在しない**。「実装」を根拠にしている |
| S27-6 | CER 純関数 | `textMetrics.test.ts` | ✅ |
| S27-7 | translate-apple | 実機スモーク+`apple-mt-smoke.ts` | ⚠️ 自動テストなし |
| S27-9 | tts-apple | 実機スモーク+`tts-bench-apple.ts` | ⚠️ 自動テストなし |
| **S27-11** | **語尾切れ対策(排水プロトコル)** | — | ❌ **SPECS に行が無い**。実装は `claude/competent-morse-04c5df` の `8a0a757` のみで **master 未マージ**([AP-08](../ANTIPATTERNS.md#ap-08)) |

(S27-8 / S27-10 は廃止 → [archive/SPECS-retired.md](../archive/SPECS-retired.md))

**注目すべき2行**:

- **S27-5**: テスト列に書いてあるのは**テストではなく実装名**。フェイルオープン
  (Apple が落ちたら whisper へ)は「Listen を止めない」ための機構なのに、
  それ自体が検証されていない。**Apple 側を触るなら、まずここにテストを足すのが安全**
- **S27-11**: master に入っていないので**語尾切れは現在も再現する**。
  取り込むなら `8a0a757` だけ cherry-pick(同ブランチの他2コミットは
  master の S30-6 と趣旨が重複する)

## 参考: Apple 側にゲートが無いことの実測

```
scripts/stt-apple.swift             rms|vad|minUtterance の参照   0件
src/main/pipeline/stt/appleSpeech.ts                             0件
--- 対して ---
src/main/pipeline/stt/streamingSession.ts                       18件
src/main/pipeline/stt/localWhisper.ts                            1件
```

whisper 側には S1-7(有声0.4秒未満は推論前に破棄)と S1-11(適応VAD)がある。
**Apple 側は素通し。** これが [CORE-0](../PRINCIPLES.md#core-0) の5件目
(whisper 時代のゲートを S27 で Apple を足したときに広げなかった)。

## 完了の定義

[AGENTS.md](../../AGENTS.md) の「完了の定義」に従う。加えて本件では:

- 音声経路に触れるので **E2E を通すか、通せない理由と実機確認手順を明示**する
- 直したら **[ANTIPATTERNS.md](../ANTIPATTERNS.md) に1件足す**(「同性質の箇所」と「前提」を空にしない)
- **[CORE-1](../PRINCIPLES.md#core-1) のモード×レーン表**を触るなら必ず更新する
