# R16 話者分離設計

> **役割**: 話者分離の方式比較と設計意図。**実装済みの振る舞いは SPECS.md S10 が正**。
> **状態**: V1実装済み。閾値は実録音で 0.75→0.55 へ再校正(2話者実会議での再検証は継続)。

**結論:** V1 は、既存 STT の発話境界と sherpa-onnx の話者埋め込みを使う、2話者想定のローカル・オンラインクラスタリングを採用する。  
**理由:** partial 字幕を待たせず、16 kHz mono の既存音声を再利用でき、whisper.cpp large-v3-turbo と日英中対応を維持できる。  
**段階導入:** V1 で固定上限2話者と安定した `S1`/`S2` を実現し、実測データを基に V2 で可変話者数・重なり発話への対応を拡張する。

最終確認日: 2026-08-06

## 1. 目的と前提

本書は [REQUIREMENTS.md](./REQUIREMENTS.md) の R16 を実装可能な設計へ落とすものであり、実装仕様の正本ではない。実装時は先に `SPECS.md` へ仕様 ID とテスト対応を追加する。

- 入力は Core Audio タップから得る会議出力のミックス1本で、PCM16 / 16 kHz / mono である。Zoom 等から参加者別チャンネルや参加者 ID は得られない。
- STT の既定は端末内=Apple SpeechAnalyzer優先/whisper.cpp多言語`large-v3-turbo`縮退、Boost=OpenAI Realtime(S62/S32)。以下は設計当時(whisper擬似ストリーミング)の前提。現在の擬似ストリーミングは約400 msごとに partial、約700 msの無音で final を出す。
- 目標は本人同定ではなく、1会議内で一貫した匿名ラベル `S1`, `S2`, ... を付ける speaker diarization である。会議をまたいだ人物名との紐付けや声紋の永続化は行わない。
- `me` は別マイク・別 STT セッション由来の予約ラベルであり、相手音声のクラスタ対象に含めない。
- mono ミックス中で同時に話す2人を完全に分離することは、話者埋め込みだけではできない。V1 は非重畳または支配的話者がいる発話を対象とし、低信頼時は誤った確定ラベルより `S?` を選ぶ。
- レイテンシを優先し、話者判定のために partial 表示をブロックしない。final の話者確定も R17 の約2秒の集約待ち時間内に完了させる。

## 2. 選択肢の比較

精度はこのアプリ固有の mono 会議音声で未計測のため、公開機能と方式から見込む相対評価である。採用前後に §6 の同一 fixture で実測する。

| 案 | レイテンシ影響 | 精度期待値 | 導入コスト（モデル・依存） | ストリーミング適合性 | 日本語対応 | 判定 |
|---|---|---|---|---|---|---|
| sherpa-onnx 話者セグメンテーション + 話者埋め込み + クラスタリング | **中〜大**。公式の diarization は音声区間全体を渡す offline API。短いローリング窓化では窓確定待ちと境界再計算が生じる | **中〜高を期待**。発話重なりを扱う segmentation があり、4話者の公式例もある。ただし短窓オンライン化による精度低下は要実測 | **中〜高**。sherpa-onnx arm64 runtime、segmentation ONNX、embedding ONNX の同梱・署名・ライセンス確認が必要。Node addon 直結より別プロセス化が安全 | **低〜中**。公式 API は offline。会議全体の事後処理には適するが、リアルタイムにはローリング窓、重複窓の照合、ラベル安定化を独自実装する必要がある | **○（要実測）**。音声言語ではなく声質を扱い、中国語4話者の公式例がある。日本語 fixture で閾値校正が必要 | V2以降の精度向上候補。V1既定には重い |
| whisper.cpp tinydiarize | **小**。STT 推論内で話者交替トークンを出すため別推論が不要 | **低〜中**。検出するのは speaker turn であり、安定した話者 ID や任意話者クラスタではない。交互に話すとの仮定は同一話者の連続ターンや3人以上で崩れる | **中**。対応モデルへの交換が必要。公式配布リストの対応モデルは `small.en-tdrz` で、設計当時の `large-v3-turbo` はそのまま使えない | **中**。Whisper の区間推論には自然だが、turn marker から `S1`/`S2` への追跡は別途必要 | **×**。公式対応モデルが英語専用 `.en`。日英中 + auto の要件と両立しない | 不採用 |
| Deepgram streaming diarization | **中**。ネットワーク往復が加わるが、Nova streaming は単語ごとの speaker を返す | **高を期待**。マルチ話者会議向けの管理サービス。ただし streaming diarizer は v1 で、実音源評価が必要 | **中**。新規モデル配布は不要だが API キー、従量課金、音声外部送信、障害時フォールバックが必要。既存 `deepgram.ts` のイベント解析変更も必要 | **高（Nova-3 `/v1/listen`）**。ただし現行実装の Flux `/v2/listen` は speaker diarization 非対応なので、Nova-3 への経路分岐が必要 | **○**。Nova-3 は日本語を含む。日英中 auto/code-switch の挙動は別途確認する | オプトイン比較・フォールバック候補。ローカル既定にはしない |
| 独自軽量案: 発話間ギャップ + 話者埋め込みのオンラインクラスタリング | **小**。STT と並行して音声リングバッファを保持し、final の発話窓だけ埋め込む。partial は無遅延、final への追加予算 p95 150 ms | **中を期待**。非重畳の2話者には十分見込める一方、短い相槌、雑音、重なり発話は弱い。アプリの実音源で直接調整できる | **低〜中**。sherpa-onnx の embedding extractor と ONNX 1本のみ。segmentation モデルは不要。オンラインクラスタと閾値は自前 | **高**。既存 VAD/final 境界をそのまま利用し、発話単位で逐次確定できる | **○（要実測）**。埋め込みは文字言語に依存しないが、採用モデルの学習言語差は日本語 fixture で検証する | **V1推奨** |

### 比較上の根拠

- sherpa-onnx の公式 diarization API は、segmentation model、speaker embedding extractor、clustering を組み合わせた **offline** 処理である。公式例は 16 kHz mono と、既知話者数または cluster threshold を使う。[sherpa-onnx C API](https://k2-fsa.github.io/sherpa/onnx/c-api/html/speaker_diarization.html)、[pre-trained models](https://k2-fsa.github.io/sherpa/onnx/speaker-diarization/models.html)
- sherpa-onnx は埋め込み抽出だけの C API も公開しているため、フル diarization を使わず、発話境界とクラスタリングを本アプリ側で持てる。[speaker embedding API](https://k2-fsa.github.io/sherpa/onnx/c-api/html/speaker_embedding.html)
- whisper.cpp は `-tdrz` を experimental とし、`-tdrz` 対応モデルを要求する。公式モデル一覧では `small.en-tdrz` が掲載され、`large-v3-turbo` は tdrz モデルではない。[whisper.cpp README](https://github.com/ggml-org/whisper.cpp#speaker-segmentation-via-tinydiarize-experimental)、[model list](https://github.com/ggml-org/whisper.cpp/blob/master/models/README.md#available-models)
- Deepgram の live diarization は単語に speaker 番号を返す。Nova-3 は streaming・マルチ話者会議・日本語に対応する一方、Flux と Nova-3 の公式比較では Flux の speaker diarization は非対応である。[diarization](https://developers.deepgram.com/docs/diarization)、[Flux vs Nova-3](https://developers.deepgram.com/docs/flux/flux-nova-3-comparison)、[models and languages](https://developers.deepgram.com/docs/models-languages-overview)

## 3. 推奨構成

### 3.1 データフロー

```text
Core Audio tap: PCM16 / 16 kHz / mono
  ├─→ local whisper.cpp session ─→ partial SttEvent ───────────────→ listen.onSttEvent
  │                              └→ final SttEvent ─┐
  └─→ timestamped audio ring buffer ────────────────┼─→ speaker assigner
                                                    │    ├─ speech trim / quality gate
                                                    │    ├─ sherpa-onnx embedding
                                                    │    └─ online clustering → S1/S2/S?
                                                    └─→ final SttEvent.speaker
                                                         └─→ R17 segment aggregator
                                                              └─→ translate/store/UI
```

STT と diarization は同じ PCM と単調増加する audio clock を共有する。renderer の到着時刻や壁時計ではなく、投入済みサンプル数から `startMs` / `endMs` を決め、STT final の時刻区間とリングバッファをずらさない。リングバッファは推論遅延と前後マージンを吸収できる長さ（初期値15秒、config 集約）を保持する。

実装形は `SttProvider` を包むローカル `DiarizingSttProvider` 相当を推奨する。ラッパーの `SttSession.sendAudio` が同一フレームをリングバッファと内側の STT session に送り、内側から来た final を ordered queue で話者付与してから外側の `onEvent` へ渡す。これにより provider 固有の speaker を `SttEvent.speaker` に正規化し、`ListenPipeline` はローカル/クラウドの違いを知らずに済む。

### 3.2 V1: 2話者想定のオンラインクラスタリング

V1 の「2話者」は常に2人いるという意味ではなく、1会議中に作る相手クラスタを最大2個に制限する意味とする。

1. STT final の `[startMs, endMs]` に小さな前後マージンを付けて PCM をリングバッファから切り出し、無音を除く。発話間ギャップは候補窓の境界にだけ使い、「交替したから別人」という判定には使わない。
2. 有声時間、RMS、clipping 率を quality gate に通す。短すぎる相槌や重なりの疑いがある窓は centroid を更新しない。
3. L2 正規化した埋め込みと centroid の cosine similarity を比較する。最初の高品質窓を `S1` とし、`S1` から十分遠い高品質窓で `S2` を作る。
4. 2クラスタ作成後は、最近傍 centroid との差と1位・2位の margin の両方が閾値を満たす場合だけ `S1`/`S2` を確定する。曖昧なら `S?` とし、centroid 汚染を防ぐ。
5. centroid は高信頼窓だけで指数移動平均更新する。ラベル番号は「会議内で最初に確定した順」とし、Listen の start/stop で全状態をリセットする。過去の確定セグメントを後から `S1`↔`S2` と入れ替えない。

モデルはまず sherpa-onnx 公式例の 16 kHz 向け 3D-Speaker 系から、英語学習版と中国語学習版を同じ日英中 fixture で比較し、平均精度ではなく最悪言語と速度で選ぶ。モデル ID、最小有声長、similarity、margin、centroid 更新率、リング長はすべて `config.ts` に集約する。数値は設計時に固定せず、§6 の校正結果で決める。

sherpa-onnx runtime は Electron main に native addon として直接ロードせず、arm64 の小さな helper process として隔離する。main 固着を避け、helper timeout/crash 時は当該発話を `S?`（機能全体を無効化した場合は互換 fallback の `S1`）として STT・翻訳を継続する。配布時は runtime と選定モデルのライセンス、署名、notarization、モデル checksum を確認する。

### 3.3 V2: 可変話者数

V1 の実会議ログから「同一話者内 similarity」と「異話者間 similarity」の分布を匿名の集計値として得た後、次を追加する。

- 既存 centroid の最大 similarity が novelty threshold 未満なら `S3`, `S4`, ... を追加する。最大話者数を config で制限し、無制限増殖させない。
- 新クラスタ作成には複数の高品質窓または十分長い単一窓を要求し、短い相槌1回で話者を増やさない。
- centroid ごとに複数 prototype を保持し、音質・話し方の変化に追従する。近すぎる centroid は保留中に限り merge できるが、UIへ確定済みのラベル番号は再利用・改名しない。
- 重なり発話が重要な実データでは、sherpa-onnx segmentation を短い重複ローリング窓で前段に追加する。1つの STT final 内で話者交替した場合は、単語 timestamp に安全に対応できる場合だけ複数 `SttEvent` へ分割する。対応不能な重畳区間は `S?` とし、推測で単語を配らない。
- Deepgram は opt-in A/B 比較に使う。使用時は現在の Flux `/v2/listen` ではなく Nova-3 `/v1/listen` streaming diarization 経路とし、word-level speaker を連続同一話者ごとの `SttEvent` にまとめる。API 障害時はローカル経路へ戻す。

## 4. 既存アーキテクチャへの組み込み点

### 4.1 `SttEvent.speaker` の付与位置

`SttEvent.speaker` は STT provider 境界を出る前に付ける。

- ローカル: diarization wrapper が final の PCM 区間を分類し、`{ ...event, speaker: 'S1' | 'S2' | 'S?' }` を作って `SttSessionOptions.onEvent` へ渡す。現状の `localWhisper.ts` にある固定 `speaker: 'S1'` は実装時に除く。
- Deepgram: provider 内で word-level speaker を解析して `S${speaker + 1}` へ正規化する。旧 `deepgram.ts`(固定 `S1`・Flux `TurnInfo` 前提)は未配線のまま陳腐化したため 2026-08 のリファクタで削除済み。この案を採用する場合は git 履歴から復元せず Nova-3 前提で新規実装する。
- `me`: diarization wrapper を通さない。`listen.ts` が現在どおり明示引数 `speaker === 'me'` を最優先し、provider 由来ラベルで上書きしない。
- partial: 即時表示を優先する。確信できる直前ターンがある場合だけ暫定ラベルを付け、それ以外は `S?`。同じ `utteranceId` の final 到着時に確定ラベルで置換する。

埋め込み推論は非同期でも final の順序を崩してはならない。発話番号順の ordered queue を使い、後の短い発話が先に `onSttEvent` へ到達しないようにする。1発話の判定が timeout したら `S?` で解放し、後続全体を止めない。

### 4.2 `listen.ts` の `onSttEvent`

`ListenPipeline.onSttEvent` は話者を推定せず、正規化済みの `e.speaker` を `TranscriptSegment.speaker` へ写す責務に留める。優先順位は現在と同じ `me` 明示値 > `e.speaker` > 互換 fallback `S1` とする。

ただし final の後処理順は R17 実装と同時に変更する。現在の「final ごとに store、translate、Live Minutes」を直接起動する形ではなく、相手・me とも segment aggregator の出力だけを確定後処理へ流す。UI には pending segment を先に表示してよいが、翻訳・議事録・文脈の正本は aggregator が発行する revision を使う。

### 4.3 R17（セグメント結合）との順序

処理順序は必ず次のとおりとする。

```text
STT final → speaker 確定 → R17 同一話者集約 → 翻訳/再翻訳 → ContextStore・議事録
```

- 結合キーは `channel + speaker`。同一話者かつ前セグメント終端から約2秒以内なら同じ集約セグメントへ追加する。`me` は専用 channel として同じ規則を使う。
- 別話者の final が来た時点で直前話者の pending segment を閉じる。`S?` は既知話者へ結合せず、誤結合を避ける。
- speaker 判定を待たずに raw final を翻訳すると、誤った結合の訳が ContextStore に残るため禁止する。話者判定の p95 150 ms 目標は約2秒の集約窓内に吸収する。
- 集約中の表示・仮訳を許す場合も segment ID は維持し、テキスト追加時に同じ ID の訳を差し替える。古い非集約版を別セグメントとして ContextStore に残さない。
- 1つの STT final 内に実際の話者交替がある場合、V1 は支配的話者または `S?` の1ラベルになる。ギャップだけでテキストを機械的に半分へ分けない。V2 の word timestamp/segmentation 対応まで既知制約として扱う。

## 5. レイテンシ・資源・障害時動作

| 項目 | V1目標 | 動作 |
|---|---:|---|
| partial 字幕への追加遅延 | 0 ms（計測誤差を除く） | speaker embedding を待たず即時送信 |
| final 話者ラベル追加時間 | p50 50 ms以下、p95 150 ms以下 | 発話窓1本の埋め込み + cosine 比較。M5 Max 実測で採否決定 |
| リングバッファ | 初期値15秒 | PCM 約480 KB。上限固定で古い音声から破棄 |
| diarizer timeout | 200 msを初期候補 | `S?` で ordered queue を解放し STT/翻訳継続 |
| helper crash | Listen 継続 | 1回再起動。連続失敗時は会議中の diarization を無効化し `S1` fallback、UI 状態へ警告 |

話者分離は字幕・翻訳より低い優先度の補助機能とする。埋め込みの同期待ち、無制限キュー、全会議音声の保持は行わない。CPU runtime を第一候補とし、whisper.cpp の Metal 実行と資源競合させない。M5 Max 上で CPU が目標を満たさない場合のみ CoreML/Metal execution provider を比較する。

## 6. 受け入れ検証設計

### 6.1 E2E fixture

既存の `JIDO_E2E=1` デバッグ API と `/inject/meeting` を拡張して使い、実デバイスや Zoom には依存させない。

1. `/usr/bin/say` の異なる2音声、または同じ合成器の明確に異なる2 voice で、固有キーワードを含む4発話 `A1 → B1 → A2 → B2` を生成する。A1/A2 は同じ voice、B1/B2 は別の同じ voice とする。
2. 各発話を PCM16 / 16 kHz / mono へ変換し、0.9〜1.2秒の無音を挟んで1本に連結する。これは現行700 ms VADには別発話、R17には近接した会話となる長さである。
3. 音量を正規化して mono の meeting 音声として1回の Listen sessionへ注入し、末尾に finalize 無音を付ける。クラスタ状態を保つため発話ごとに Listen を再起動しない。
4. 英語2 voice の主 fixture に加え、日本語2 voice の同型 fixture を少なくとも CI 前の実機受け入れで走らせる。利用可能 voice の違いでテストが黙って skip されないよう、fixture 生成失敗は preflight failure とする。再現性を優先する場合は生成済み PCM と生成条件を repository に固定する。

話者ラベルは教師の A/B と同じ番号になる保証がないため、`A=S1, B=S2` の固定比較にはしない。次の permutation-invariant 条件をコードで判定する。

```text
label(A1) == label(A2)
label(B1) == label(B2)
label(A1) != label(B1)
set(labels) == {S1, S2}
各期待キーワードが、対応する final 集約セグメントにちょうど1回含まれる
```

すべてを満たしたときだけ R16 E2E を合格とする。`S?`、`me`、欠落、同一 voice 内のラベル揺れ、2 voice の同一ラベル化、不要な `S3` は不合格である。R17 が実装済みでも同じ判定を使えるよう、utterance ID の個数ではなく、期待キーワードを含む最終 `TranscriptSegment` とその speaker を調べる。

### 6.2 補助検証

- **単一話者負例:** 同じ voice の4発話がすべて `S1` となり、偽の `S2` を作らない。
- **順序:** 埋め込み処理時間を意図的に逆転させても、final と集約セグメントが音声順に並ぶ。
- **短発話/雑音:** 短い相槌と無音・ノイズが centroid を更新せず、後続の明瞭発話のラベルを壊さない。
- **障害:** helper timeout/crash 後も final が落ちず、翻訳が継続し、警告と fallback label が観測できる。
- **R17:** `A1 → A2` を2秒以内で連続させた fixture は1つへ結合し、`A1 → B1` は近接していても結合しない。
- **レイテンシ:** 50 ms間隔の実時間注入で `speakerAssignedAt - finalReceivedAt` を測り、p95 150 ms以下を満たす。高速注入モードの壁時計はレイテンシ判定に使わない。
- **診断用 overlap:** A/B を部分的に重ねた fixture は V1 の合否対象外として結果を記録し、V2 segmentation 導入の基準値にする。

### 6.3 実装開始前に追加する仕様・テスト

R16 の実装タスクでは、コードより先に `SPECS.md` へ少なくとも次を追加する。

- 相手 final に会議内で安定した `S1`/`S2` を付け、`me` と混同しない仕様。
- partial を diarization で遅延させず、低信頼・障害時も final を落とさない仕様。
- Listen session ごとのクラスタ初期化とラベル安定性の仕様。
- R17 の「speaker 確定後に同一話者だけを集約する」順序仕様。
- 純ロジックのクラスタリング unit test、provider wrapper の順序/timeout test、上記 E2E への対応表。

## 7. 非目標と将来判断

- V1 では実名同定、参加者名との照合、会議間の声紋保存を行わない。
- V1 では音源分離を行わず、完全な重なり発話精度を受け入れ条件にしない。
- 精度期待値だけでフル sherpa-onnx や Deepgram へ切り替えない。同一 fixture と実会議で、話者混同率、話者過分割率、final 追加遅延、STT/翻訳への影響を比較して V2 を決める。
- 音声または埋め込みの永続保存を将来追加する場合は、機能実装とは別にプライバシー、削除、暗号化、明示同意を要求する。
