# T60: 送信側をEpiAgentと完全一致させる(残差分の解消)

## 背景(必読)

同時通訳(live)は wss://api.openai.com/v1/realtime/translations(gpt-realtime-translate)を使う。
参照実装 EpiAgent(~/projects/EpiAgent/feeder/)は同じAPIで**途切れなく**動く実績があり、
ユーザー指示は「送信側の実装を完全に揃えろ」。v8ブランチ(現在checkout中)で
48k取込→整数比24k直送・言語のみのsession.update・原声ミックス廃止までは一致済み。

ペーシング実測(scripts/experiments/rt-pacing-probe.ts):
- ノイズ床あり+20msチャンク(EpiAgent条件)→ 初回デルタ1.69s・1s超の途絶ゼロ(完璧)
- 実アプリは途切れる=残差分が原因

## 参照実装(必ず読むこと)

- ~/projects/EpiAgent/feeder/src/macos_audio.cpp の class TranslationRouter(585行付近〜)
- ~/projects/EpiAgent/feeder/src/macos_openai_translation.mm

## 残差分と対応(このタスクの実装範囲)

1. **キャプチャ完全raw化**: EpiAgentはOS音声処理ゼロ(AudioQueue直、gain=1.0固定)。
   現行は src/renderer/src/App.tsx 266-270行付近で live以外はVP有効・liveでも
   constraints {ec:false, ns:true, agc:true}(ソフトNS/AGC)。**全フェーズで
   ec:false, ns:false, agc:false に固定**する(wantVp分岐と再オープン判定を単純化してよい。
   ただしループバック観測(393行付近)の既存falseはそのまま)。
   注意: 旧「全部OFFで幻覚翻訳」の実地知見(S7-10v4コメント)は旧16kアップサンプル時代の
   もので、48k直送+実測Aの結果により撤回する。コメントもその旨更新すること。

2. **WS送信を480サンプル(=20ms@24k)単位へ**: EpiAgentは pendingInputPcm_ に貯めて
   sendChunkFrames_=480 ずつ flushInputChunks() で送る。
   src/main/pipeline/translate/realtimeSpeech.ts の sendAudio24() を同じ方式にする:
   受信フレーム(1200サンプル)を内部Int16バッファへ追記し、480サンプル揃うごとに
   base64 appendを送る(端数は繰り越し)。close()で繰り越しは破棄。
   open前キュー(this.queue)の挙動は現状維持(チャンク化後のメッセージを積む)。

3. **ヘッダ一致**: EpiAgentはWS接続時に `OpenAI-Safety-Identifier: epiagent-local` を
   付けている。同様に `OpenAI-Safety-Identifier: jido-tsuyaku-local` を付ける。

4. **上記以外の差分の網羅確認**: TranslationRouter run()/InputCallback/flushInputChunks と
   我々の 48k取込(renderer capture)→index.ts分配→speak.pushAudio→live.sendFrame→
   sendAudio24 の経路を突き合わせ、送信に影響する差分が他に残っていないかをコメントで
   列挙し(なければ「なし」と明記)、あれば同様に揃える。受信・再生側は対象外(触らない)。

## 仕様書更新

- docs/SPECS.md の S7-19 行へ v2 追記: 「キャプチャは完全raw(EC/NS/AGC全OFF、
  EpiAgent同等)。WS送信は480サンプル(20ms@24k)単位の繰り越しバッファ方式。
  Safety-Identifierヘッダ付与」。S7-10v4の旧知見の撤回理由も一行残す。

## 受け入れ条件(すべて満たすこと)

1. `npm test` / `npm run typecheck` 緑(新規挙動there is: sendAudio24のチャンク分割は
   tests/realtimeSpeech.test.ts へ追加すること — 1200×2投入で480×5メッセージ、端数繰り越し確認)
2. `npx tsx scripts/e2e/consecutive.ts` (dev) V3 3言語 ✅
3. 変更ファイルは上記スコープのみ。原声ミックス等の削除済み遺産を復活させない

## 環境ノート

- 実行中のアプリ/プローブがポート8299を使うことがある。E2E実行前に
  `pkill -f "Applications/自動通訳くん.app"` で整理してよい(devアプリはE2Eが自前起動)
- コミットはしない(PMが受け入れ後に行う)
