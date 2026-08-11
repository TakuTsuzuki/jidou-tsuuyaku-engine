# T68: ローカル完結モード P2 — Kokoro ONNX TTS(S20-6〜S20-8)

設計正: docs/DESIGN-LOCAL-STACK.md。前提: P1(T67)コミット済み(S20-1〜S20-5)。
TDD必須。コミット禁止(PMが受け入れ後に行う)。ブランチは feature/local-stack のまま。

## 目的

localモードのTTSを macOS say から **Kokoro-82M(ONNX、Pythonレス)** に置き換える。
sayはフォールバックとして維持(モデル未取得・初期化失敗・未対応言語)。

- 合成エンジン: `onnxruntime-node`(CPU実行。82Mモデルなので十分)
- モデル: `data/models/kokoro/model.onnx`(onnx-community/Kokoro-82M-v1.0-ONNX fp32)
- vocab: `data/models/kokoro/tokenizer.json`(`model.vocab`: 音素1文字→id、計178定義)
- 音声: `data/models/kokoro/voices/<voice>.bin`(float32 510×1×256。トークン数でインデックス)
- **モデル/voicesはPMがダウンロード済み**。ダウンロード処理の実装は不要(P4で取得フロー化)

## G2P(音素化)方針 — 調査済み。この方針に従う

Kokoroの音素表記は本家 hexgrad/misaki 準拠。言語別に:

### ja: misaki cutlet方式の移植(新規 `src/main/pipeline/tts/kokoro/jaG2p.ts`)

参照実装: https://github.com/hexgrad/misaki/blob/main/misaki/cutlet.py (Apache-2.0/MIT由来。
ファイル冒頭に出典コメントを書く)。アルゴリズム:

1. 正規化: NFKC、全角英数→半角、半角カナ→全角、数字列→漢数字(下記num2kana)
2. 形態素解析: **kuromoji**(npm, Apache-2.0)で読み(カタカナ)を取得 → ひらがなへ変換
3. ひらがな→IPA: cutlet.pyの `HEPBURN` テーブルを**そのまま移植**(き→kʲi、し→ɕi、
   ふ→ɸɯ、う段→ɯ、す→sɨ、ら行→ɾ、わ→βa 等。2文字の拗音・外来音ダイグラフ含む)
4. 特殊かな: `ー`→`ː` / `っ`→`ʔ`(語末残存は除去) / `ん`→後続音で m(m,p,b前)・
   ŋ(k,ɡ前)・ɲ(ɲ,ʨ,ʥ前)・n(n,t,d,ɾ,z前)・ɴ(その他/語末)/ 捨て仮名(ゃゅょぁぃぅぇぉ)は
   前の音節の母音を差し替え
5. 記号: 。→. 、→, ？→? 等のマップ(cutlet.py PUNCT準拠)。ASCII語はそのまま通す
   (英単語混在は既知の劣化点としてコメントに明記)
6. アクセント情報は付与しない(kuromoji/IPADICに高低アクセントが無い。品質への影響は
   実機試聴で判断=設計書§6-4)

数字→漢数字: `num2kana` 相当の小さな純関数を新規実装(`jaNumber.ts`)。
少なくとも 0〜9999兆 の整数と小数点(「点」)を読み下せること。

### zh: misaki transcription方式の移植(新規 `src/main/pipeline/tts/kokoro/zhG2p.ts`)

参照実装: https://github.com/hexgrad/misaki/blob/main/misaki/zh.py と
https://github.com/hexgrad/misaki/blob/main/misaki/transcription.py (pinyin-to-ipa由来、MIT)。

1. **pinyin-pro**(npm, MIT)で文→音節ごとの (声母initial, 韻母final, 声調tone 1〜5) を取得
   (`pinyin(text, { type:'all', toneType:'num' })` が surface/initial/final/num を返す)
2. transcription.py の `INITIAL_MAPPING` / `FINAL_MAPPING`(各候補リストの**先頭**を採用)を
   移植して IPA へ。声調は tone1→`→` tone2→`↗` tone3→`↓` tone4→`↘` tone5(軽声)→無印
   (misaki `retone` の写像。IPA中の `˧˩˧`→`↓` 等と同じ結果になるよう、韻母IPAの直後に付す)
3. 儿化・変調(tone sandhi)・数字正規化は**やらない**(misaki legacyパス相当。品質への影響は
   試聴で判断)。数字はpinyin-proが読めるならそのまま、読めなければスキップ
4. 句読点マップ(zh.py `map_punctuation` 準拠)

### en: espeak-ng WASM(既製npm)

- **phonemizer**(npm, Apache-2.0ラッパー。中身はespeak-ng WASM)で `en-us` をIPA化
- 後処理は kokoro.js の実装を移植:
  https://github.com/hexgrad/kokoro/blob/main/kokoro.js/src/phonemize.js
  (数字・通貨・時刻の展開、`ɹ`等の置換、句読点保持)。出典コメント必須
- **ライセンス注意**: espeak-ng本体はGPLv3。ファイル冒頭とdocs/DESIGN-LOCAL-STACK.mdの
  §7(あなたが追記)に「商用配布時に要再判断。en TTSのみの依存で、外せばja/zhは無影響」と明記

## 対象ファイル

- 新規 `src/main/pipeline/tts/kokoro/jaG2p.ts` / `jaNumber.ts` / `zhG2p.ts` / `enG2p.ts`
- 新規 `src/main/pipeline/tts/kokoro/tokenize.ts` — 音素列→id列(vocab参照、不明音素は
  除去しdebugログ1回、前後に0パディング、最大510トークンで文分割済み前提の切詰め)
- 新規 `src/main/pipeline/tts/kokoro/KokoroTts.ts` — `TtsProvider` 実装
- 新規 `src/main/pipeline/tts/kokoro/index.ts` — 公開境界(`createKokoroTts()` と
  `kokoroModelReady()`: モデル/vocab/voicesの存在チェック)
- 変更 `src/main/pipeline/tts/index.ts` — S20-5の選択関数: local時 Kokoro可用ならKokoro、
  不可ならsay
- 変更 `src/main/pipeline/tts/sayStream.ts` — 内側 `TtsProvider` 注入は実装済みなので、
  local時にKokoroTtsを注入した `LocalStreamTts` として使えるようにする(クラス名は
  変えなくてよい。providerのname表示だけ実態に合わせる)
- 変更 `src/main/pipeline/simul/index.ts` — `createStreamingTts(pref, mode)` local分岐で
  Kokoro可用ならKokoro注入のストリームを返す
- 変更 `src/main/config.ts` — `config.kokoro` 追加(下記)
- 新規 `scripts/tts-kokoro-sample.ts` + npm script `sample:kokoro` — ja/zh/en各voiceの
  サンプルWAV生成(実行はPM)
- 新規 `tests/kokoroG2p.test.ts` / `tests/kokoroTts.test.ts`
- `docs/SPECS.md` §S20 に S20-6〜S20-8 追記
- `package.json` — dependencies: `onnxruntime-node` `kuromoji` `pinyin-pro` `phonemizer`
  (+`@types/kuromoji` devDependencies)。electron-viteのexternal設定が必要なら
  `electron.vite.config.ts` を確認して追加(onnxruntime-nodeはネイティブ.node)

## config.kokoro

```ts
/** S20-6: ローカルTTS(Kokoro-82M ONNX)。取得: 現状PM手動/P4で取得フロー化 */
kokoro: {
  modelPath: join(projectRoot, 'data/models/kokoro/model.onnx'),
  vocabPath: join(projectRoot, 'data/models/kokoro/tokenizer.json'),
  voicesDir: join(projectRoot, 'data/models/kokoro/voices'),
  /** R23: 言語→voiceはconfigで差し替え可能(ハードコード禁止) */
  voice: { ja: 'jf_alpha', en: 'af_heart', zh: 'zf_xiaoxiao' } as Record<Lang, string>,
  speed: 1.0,
  sampleRate: 24000,
  maxTokens: 510,
  label: 'Kokoro-82M (ONNX)'
}
```

## KokoroTts 実装要点

- 遅延初期化: 初回synthesize時に `InferenceSession.create(modelPath)`+vocab読込
  (Promiseをキャッシュ、並行呼び出し合流)。初期化失敗はエラーを投げず**SayTtsへ内部
  フォールバック**し、`console.warn` 1回(上位の縮退経路を増やさない)
- voice bin: 言語→voice名→`voices/<name>.bin` をfloat32で読み、`style = data[min(トークン数,509)]`
  (256次元)を入力へ
- 入力: `input_ids` int64 [1,N](前後0パディング)、`style` float32 [1,256]、`speed` float32 [1]
- 出力: float32 24kHz波形 → PCM16へ変換し **WAV(LEI16@24000 mono)** を返す
  (SayTts互換。既存 `wavToPcm24k` がそのまま剥がせる形式)
- `cancel()`: フラグで結果破棄(ONNX runは中断不可。合成は文単位なので許容)
- 未対応言語(Lang外)は来ない型だが、voice未定義ならsayフォールバック
- kuromoji辞書ロード(数百ms)も遅延初期化に含めPromiseキャッシュ

## テスト(TDD。describeへ仕様ID)

- **S20-7 jaG2p**: 「こんにちは」→ `koɴɲiʨiβa`(ん→ɲ: 後続ɲi)ではなく実テーブルに従う
  正確な期待値をテーブルから**手計算で**導いて書く(実装からコピーしない)。
  少なくとも: 拗音(きょう→kʲoː)、促音(きって→kiʔte)、長音、ん文脈5種、数字読み、句読点
- **S20-7 zhG2p**: 妈(ma1)→`ma→`、你好(ni3 hao3)→声調記号付きIPA、句読点。
  R23: zhケースはここで担保
- **S20-7 enG2p**: 短文がvocab内音素のみになること(espeak WASMの実行を含む。
  重ければ`it.skipIf`等でCIゲートせずローカル実行前提にしない=普通に動くはず)
- **S20-6 tokenize**: vocab外音素の除去、0パディング、510超の切詰め
- **S20-6 選択**: kokoroModelReady()=false(パス差し替え)でsayへ縮退
- KokoroTts本体のONNX実行はユニットでは**モック**(実推論は下記スモークとPMのサンプル生成で)

## scripts/tts-kokoro-sample.ts(実行はPM)

- `data/tts-samples/` へ以下を生成:
  ja×(jf_alpha, jm_kumo)、zh×(zf_xiaoxiao, zm_yunjian)、en×(af_heart)の各WAV
  +比較用にsay(Kyoko/Tingting/Samantha)の同文WAV
- サンプル文はスクリプト内の定数(ja: 会議で使う自然な2文程度+数字・拗音・長音を含む/
  zh: 同等/en: 同等)
- 各ファイルの合成所要msをコンソールへ表示

## 受け入れ条件

1. `npm test` 全緑・`npm run typecheck` 緑・`npm run build` 緑
2. `npm run test:listen:local` が引き続き緑(P1スモーク。TTS選択がKokoroになっても完走)
3. cloudモードの挙動不変。キャプチャ層・whisper・llama系(P1成果)に触れない
4. SPECS.md §S20-6〜S20-8 追記(S20-6: Kokoro合成+選択/フォールバック、S20-7: G2P、
   S20-8: サンプル生成スクリプト)
5. 新規依存のライセンスを DESIGN-LOCAL-STACK.md §7「依存ライセンス」として追記
   (onnxruntime-node MIT / kuromoji Apache-2.0 / pinyin-pro MIT / phonemizer Apache-2.0
   +espeak-ng GPLv3注意 / Kokoro-82M Apache-2.0 / Qwen3 Apache-2.0)
6. `data/` `vendor/` 配下や巨大ファイルをgit管理に入れない

## 禁止事項

- npmパッケージの実行時ダウンロード(オフライン保証を壊す)。espeak WASM・kuromoji辞書は
  node_modules同梱であること(phonemizerとkuromojiはバンドル済みのはず。要確認、
  実行時fetchするならその依存は使わず代替を相談としてSPECSに書き残す)
- Python依存の追加
- say.ts の削除・挙動変更(フォールバックとして必須)
- git commit
