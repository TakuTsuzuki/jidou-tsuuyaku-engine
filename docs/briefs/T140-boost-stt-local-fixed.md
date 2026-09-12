# T140 — R25改訂: BoostのSTTを端末内Apple SpeechAnalyzerに固定し、外部APIを通訳2方式+議事録LLMに限定する

> **役割**: 2026-09-12のowner裁定(柔軟な課金体系スレッドで下され、engineへ依頼)を仕様と実装へ落とす指示書。
> **裁定の原文要旨**: Boost中のSTTはローカルApple SpeechAnalyzerに固定。Boostで外部APIを使うのは同時通訳・逐次通訳(gpt-realtime-translate)・議事録LLM(gpt-5.6-terra)の3つだけ。単位=円残高(rate card×実利用)、単価倍率×3.0、1,000円チケット×N枚。
> **状態(2026-09-13)**: owner着手指示(「プランを立てて Astra=Codex gpt-6-astra に書かせる」)。§0の分岐は解消済み: **規則=Apple SpeechAnalyzer が対応する言語(de/en/es/fr/it/ja/ko/pt-BR/zh-Hans)では Boost 中も STT を端末内に固定。対応しない言語(Core 12 の hi/id/vi/ar など)では Boost が relay の `listen` lane で cloud STT を使う**(レーン単位: 相手ch と自分ch はそれぞれの言語で判定)。relay の STT lane は撤去ではなく言語別に開閉する。価格は「いかなる組み合わせでも1,000円チケット、赤字にならない」(owner 2026-09-13)。非対応言語では listen 原価が乗り 1,000円の持ちが短くなる(policy参照シナリオで約0.7h。目安表示は別タスク)。実装者=Codex CLI(gpt-6-astra)、worktree `.worktrees/t140`、branch `codex/t140-boost-stt-per-language`。

## 0. 着手前に確認する点(仕様の分岐。ownerの一言で決まる)

0. **裁定の精密化(実機計測 [LANGUAGE-COVERAGE](../../../docs/audits/LANGUAGE-COVERAGE-2026-09-12.md))**: Apple STTは9言語(Core 12のhi/id/vi/arは非対応)、Apple MTは19言語。規則は「**Apple STTが対応する言語ではBoost中もSTTは端末内固定、対応しない言語(T2/T3)ではBoostがcloud STTでSTTを強化**」「**Apple MTが対応する言語では字幕翻訳は端末内(T141のベンチで差が小さいことを確認後)、対応しない言語(T3)はBoostで解禁(グレーアウト+『Boostで解禁』)**」。edition差は無し(PRINCIPLES CORE-1)。この対応は言語catalogのデータ(languageCapabilities)に行として持ち、コードはそれを投影する。
0b. **Q1 owner裁定(2026-09-12)**: 固定ではなく**言語ペアごとにベンチマークで決める**。「早い・安い・うまい」の3軸で端末内が十分なら端末内、端末内が悪いペアはBoost。どのペアがBoostになるかは**UIに明記**(グレーアウト+「Boostで解禁」/「Boostで強化」を、一目で分かる高品質な表現で。曖昧な注記にしない)。判定の入力=T141の結果+[LANGUAGE-COVERAGE](../../../docs/audits/LANGUAGE-COVERAGE-2026-09-12.md)の階層。判定の出力=言語catalogのデータ(ペア×lane×path)であり、コードはそれを投影する(edition差なし)。UI設計=T142。
1. ~~**Boostのlisten(字幕のみ)モード**~~(0bで解決): STTが端末内固定なら、字幕の翻訳(text→text)も端末内Apple MTでよいか、relayのpush翻訳を残すか。前者ならlistenモードはBoostで外部APIを一切使わず、Boost=通訳2方式+議事録LLMだけになる(裁定の文言と整合)。**推奨: 前者**。
2. ~~同時通訳・逐次通訳の音声経路~~ **platform側で回答済み(2026-09-12)**: relay契約は不変(asyncapiのlane語彙はR-42で「変えない」)。engineが`listen` laneを開かず`stt_result`を要求しないだけ。server rate cardの`listen`行はowner-9のrate card版で扱う。
3. ~~R25-3の縮退~~ **platform側で回答済み**: 読み替え不要。Boostのcloud lane(同時通訳/逐次/議事録)が開始・継続不能→端末内へ縮退は現行R25-3のまま。STTは最初から端末内なので縮退対象から外れるだけ。
4. ~~Personal版~~ **owner裁定済み(2026-09-12)**: PersonalとCommercialは完全に同一の規則、単一データで管理(PRINCIPLES CORE-1に明記)。再質問しない。

## 1. 仕様変更(実装前に文書を先に直す)

- `docs/REQUIREMENTS.md` R25-2(v3)→(v4): 「高性能モードのSTT主経路はOpenAI Realtime transcription」を廃止し「Boost中もSTTは端末内(R25-5のApple優先/Whisper縮退)。外部APIは同時通訳・逐次通訳の音声翻訳と議事録LLMだけ」へ。R25-3を上記3へ。
- `docs/PRINCIPLES.md` CORE-1 モード×レーン表: Boost列のSTT行を「端末内」に、翻訳(字幕)行を確認点1の結論に。
- `docs/SPECS.md`: S61(入場判定はそのまま)、S62(「LocalまたはBoost縮退時」→「常に」)、S39-10(必須3 laneから「relay STT」を外し、通訳lane+議事録LLMの2 laneへ)、S66-3/S67の縮退理由は不変。新S69として本改訂を採番。
- `docs/ARCHITECTURE.md` レイテンシ予算: Boostの字幕遅延はS62の端末内値(final lag中央値203ms)に置き換え。
- `docs/ANTIPATTERNS.md`: 実装完了時にPMが追記。
- root: `docs/product/PROCESSING-MODE-STATE-MODEL.md` の状態モデルに変更が要るか確認(処理モード自体は不変の見込み)。

## 2. 実装(対象ファイル)

- `src/main/runtime/AudioRuntime.ts`(`relay?.sttProvider`の採用箇所)、`src/main/runtime/BillingRuntime.ts`(cloudReadyTransitionの必須lane判定)、`src/main/commercial/relay/coordinator.ts`(`sttProvider`の廃止または`stt_result`無視、`onCloudLaneStopped`のlane集合)、`src/main/pipeline/stt/`(OpenAI Realtime transcription providerの撤去または休止)、`src/main/listen.ts`(Boost時のSTT選択)、`src/main/personal/edition.ts`(Personal側の同規則)
- 関連CORE: **CORE-1**(モード×レーン表を必ず更新)、**CORE-2**(capture〜STT投入で音声を捨てない)、**CORE-4**(language必須)、**CORE-5**(非既定ペアzh含むテスト1件)、**CORE-8**(実音声の証拠なしに完了しない)
- 関連AP: AP-03(相手chの遅延)、AP-16(共有プロセスへの追加)、AP-17(レーン・依存の削除。**先に読む**)、AP-78(契約の手写し)

## 3. 受け入れ条件

- `npm test` / `npm run typecheck` / `npm run check:docs`
- E2E: `test:e2e`(V1/V2/V5/V8/V11)+ `test:e2e:language-v2` でBoost中の字幕が端末内STTから出ること、relayの`stt_result`が字幕に混入しないこと、同時通訳・逐次通訳の音声経路が回帰しないこと
- 実音声: S63 OWNERコーパスgateをBoost経路で再走(CORE-8)。Boost中の字幕final lagがS62の値と同等
- 課金: Boost中にrelayが`listen` modeの予約を作らない(server rate cardのlisten単価を消費しない)ことをrelay.test + staging実走で確認
- 文書: §1の全件。モード×レーン表の更新を含む
