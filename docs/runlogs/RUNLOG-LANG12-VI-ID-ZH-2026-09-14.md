---
id: engine/runlog-lang12-vi-id-zh-2026-09-14
type: review
status: active
tags: [stt, translate, language, release]
updated: 2026-09-14
---

# 12言語主張の実機確認 — 相手 vi / id / zh-Hans × 自分 ja(2026-09-14)

> **役割**: 宣伝動画に「12言語対応」「ベトナム語・インドネシア語・中国語の相手」を載せる前に、
> 相手発話の文字起こし→日本語訳が**実機で**動くかを pair × 経路で記録する。製品仕様・SPECSは変えない。
> **更新条件**: 同じ3 pairをBoost経路で実走したとき、または端末内STT/翻訳の構成(S62/S69-2)が変わったとき。
> **前提文書**: [言語設定V2](../../../docs/product/LANGUAGE-SETTINGS-V2.md)(Core 12。「選べる」≠「品質検証済み」)、
> [言語被覆の集合演算](../../../docs/audits/LANGUAGE-COVERAGE-2026-09-12.md)(Apple STT ⊂ Apple MT ⊂ Whisper)、
> 診断キャプチャ契約 [SECURITY-PRIVACY §4.3](../../../docs/security/SECURITY-PRIVACY.md)。

## 結論

- **端末内(標準)経路で3 pairとも「相手発話の文字起こし→日本語訳」が実アプリで動いた。** ただし vi / id は
  **利用者が設定の「言語データを準備」でApple翻訳の言語データを1回ダウンロードするまで訳が出ない**(fresh Macの初期状態は `supported`)。
- 品質は zh-Hans(Apple STT+Apple MT)が◎、vi が○、id が△(whisperの語分割の乱れが訳文に伝播する)。
- **Boost(cloud)経路は未検証**: OWNER環境に OpenAI キーが無い(`engine/.env` の `OPENAI_API_KEY` は空、実アプリのアカウント欄も「未設定」)。
  zh-Hans は S69-2 により Boost 中も STT が端末内 Apple 固定なので端末内と同一結果になることだけ確認した。
- **動画での言い切り判定**: 「ベトナム語・インドネシア語・中国語の相手の話が日本語字幕になる」は端末内経路の実機証拠付きで言ってよい。
  「12言語対応」は「12言語を**選べる**」の意味なら仕様どおりだが、残り9言語(ko/es/fr/de/pt-BR/hi/ar と ja→X 方向)と Boost 経路は本runで未検証のため、
  **品質を含意する表現(「12言語を高精度に通訳」等)は避け、vi/id については「初回に言語データのダウンロードが要る」ことを画面に出さない場合は動画内で1言添える**のが安全。

## 前提と方法

| 項目 | 値 |
|---|---|
| 端末 | OWNER Mac(macOS 26、Apple Intelligence有効) |
| engine | master `6f3d562`。実アプリ=`/Applications/自動通訳くん.app`(0.1.0 personal、2026-09-11 20:23 build、起動中のものをそのまま使用) |
| 端末内STT | S62: Apple SpeechAnalyzer 優先、非対応言語は whisper.cpp `large-v3-turbo`(Metal)へ縮退 |
| 字幕翻訳 | Apple Translation(`listen` lane)。**Boost中も字幕翻訳は端末内Apple MT**(S69-2。relay push翻訳はCommercialのみ) |
| Boost STT | S69-2: Apple STT対応言語(zh-Hans)は端末内固定、非対応言語(vi/id)は OpenAI Realtime `gpt-4o-mini-transcribe` |
| テスト音声 | edge-tts ニューラル音声(vi-VN-HoaiMy / id-ID-Gadis / zh-CN-Xiaoxiao)で商談3文を合成。台本は `test-results/language-coverage/lang12-vi-id-zh-20260914/script.json`。個人データなし |
| 経路1(部品) | `scripts/experiments/lang12-pair-probe.ts`: 製品クラス(`probeAppleSpeechReadiness`/`decideLocalSttEngine`/`AppleSpeechStt`/`LocalWhisperStt`/`OpenAiRealtimeStt`/`AppleTranslator`/`probeApplePairReadiness`)に16kHz PCMを実時間で投入 |
| 経路2(実アプリ) | 実アプリで相手言語を切替→開始→`afplay` でシステム出力へ再生(system tap経由)→画面を`screencapture`。相手/自分レーンとも実マイク・実tap |
| 証跡 | 内容を含まないJSON/ログ: `test-results/language-coverage/lang12-vi-id-zh-20260914/`。音声・スクショ・manifest: root `.local-diagnostics/lang12-vi-id-zh-20260914/`(git追跡外、§4.3、`delete_after_diagnosis`) |

## 結果(pair × 経路)

判定: 認識=相手言語を正しく文字起こしできたか / 訳=3段階(◎意味・数値・日付が全部保持 ○軽微な欠落 △意味が崩れる文がある ✗訳が出ない)。
遅延=再生終了から訳表示までの体感(実アプリ)。

| pair | 経路 | readiness(Apple STT / Apple MT) | 認識 | 訳 | 遅延 | 症状・備考 |
|---|---|---|---|---|---|---|
| ja←zh-Hans | 端末内 | installed / installed | ○ Apple STT。3文を1発話として確定 | ◎ 「来四半期にこの製品を300セット注文…11月15日以前に納品…可能でしょうか」 | 再生終了後 約3〜5s(Apple STTが無音後に一括final→訳) | 数値・日付・依頼の意図すべて保持 |
| ja←zh-Hans | Boost | (同上。S69-2でSTTは端末内固定) | ○ | ◎ 同一結果(部品probe) | — | 実アプリのBoostは未検証(キー無し) |
| ja←vi | 端末内 | **unsupported** / supported→**installed**(要ダウンロード) | ○ whisper large-v3-turbo。1回目「quý sao」(quý sau=来四半期の誤認識)、実アプリ再走では正しく「quý sau」 | ○ 「本日はお時間をいただき…次の四半期にこの製品を300セット注文したいです」「11月15日までに商品をお届けいただけますか」 | 再生終了後 **≤2s** で全文+訳(2文に分割) | ダウンロード前は `not-installed (prepare)` で訳✗。設定の言語欄に「言語データを準備」ボタンが出る |
| ja←vi | Boost | unsupported / installed | **未検証**(`OpenAI APIキーが未設定です` でcloud STT開始不能) | (字幕翻訳は端末内Apple MTで同一) | — | Boost の付加価値は cloud STT(vi はApple STT非対応=T2)。キー投入後に同スクリプトで再走可 |
| ja←id | 端末内 | **unsupported** / supported→**installed**(要ダウンロード) | △ whisper。語の分割が乱れる: 「kuartal ber ikutnya」「penyiriman」「uni」 | △ 「四半期にこの製品を300個注文したいと考えております。彼についてください。」(「次の」欠落+「ber ikutnya」が「彼について」に化ける)/「配達は15日までに完了できますか？11月ですか？」 | 再生終了後 **≤2s** | 1文目「おはようございます。本日はお時間をいただき…」は◎。数値300と15日は保持、月が分離 |
| ja←id | Boost | unsupported / installed | **未検証**(同上) | (同上) | — | cloud STTなら語分割の乱れが消える見込みだが証拠なし |

readiness の生出力: `apple-stt-probe.json`(`vi-VN`/`id-ID` は `supported:false`)、`apple-mt-probe-after-prepare.json`(3 pair `installed`)。
ダウンロード前の翻訳失敗ログ: `console-run1-local-before-prepare.log`。

## 併せて観察したこと(本runの主題外。裁定・修正は別途)

1. **静的pair capability台帳に ja↔vi / ja↔id / ja↔zh-Hans が無い**(`src/shared/generated/languageCapabilities`、rev 2026-08-23.2 は英語起点22 pairのみ)。
   端末内の Start→字幕翻訳は台帳を参照しないので動くが、逐次/同時通訳と Boost listen は `prepareTranslationFeatureStart` の guard で
   `pair_unavailable`(「この言語ペアの通訳は現在の処理経路では利用できません」)になる設計。実アプリで相手=id のまま「逐次通訳する」を押すと
   「翻訳・通訳の状態を確認しています。会議は継続しています。」の帯が35秒以上残り理由表示に至らなかった(1回観察、未切分け。`app-screens/app-consecutive-id-ja-attempt-2.png`)。
   動画で「通訳」(音声で返す)まで見せるなら台帳と guard の扱いを先に決める必要がある。
2. **whisper の幻聴**: 別アプリ(QuickTime)の日本語ナレーションがsystem tapへ混入した状態で相手=vi にすると、
   whisper がベトナム語の定型句(「チャンネル登録して…」)を生成し字幕として表示された(`app-screens/app-local-vi-ja-2.png`)。
   相手=vi/id(whisper縮退言語)で相手側に日本語や無関係音声が流れる会議では起こり得る。Apple STT言語(zh)では未観察。
3. 実アプリの自分レーンに、検証中のOWNER発話(実マイク)が混入し id/vi に翻訳された。内容はここに記録しない(スクショは §4.3 隔離内)。
4. Apple翻訳 `prepare` は `translate-apple` を親プロセス生存のまま実行する必要がある(親が先に終わると `unknown`)。製品経路(設定ボタン)は満たしている。

## 未確認事項

- Boost 経路の vi / id(cloud STT)。OWNER が `OPENAI_API_KEY` を `engine/.env` に置けば
  `npx tsx scripts/experiments/lang12-pair-probe.ts <audioDir> <outDir> --route cloud` で同条件の部品probeが走る。実アプリはアカウント欄にキー保存後、クラウドON→開始→`afplay`。
- 残り9言語と ja→X 方向、実人声・雑音下・60分の安定性(LANGUAGE-SETTINGS-V2 §3.2 の出荷証拠)。
- 観察1の帯滞留の原因(NinjaMic自己診断待ちか guard の応答欠落か)。

## 後始末

- 実アプリの相手言語を `简体中文` から切り替えたまま(`Bahasa Indonesia`)。OWNER が戻す。
- QuickTime Player で再生中だった `課金形態.mp4` を 158.8s で一時停止した(tapへの混入防止)。再開は OWNER。
- Apple 翻訳の言語データ(vi→ja, id→ja)はこのMacにダウンロード済みのまま。fresh Mac の挙動を再現するには System Settings の翻訳言語から削除する。
