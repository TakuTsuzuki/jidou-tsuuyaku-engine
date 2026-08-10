# T69: ローカル完結モード P3 — E2E localプロファイル+オフライン完走+ベンチ拡張(S20-9〜S20-11)

設計正: docs/DESIGN-LOCAL-STACK.md。前提: P1/P2コミット済み(S20-1〜S20-8)。
コミット禁止。E2E・ベンチの**実行はPM**(あなたはスクリプト整備と乾式検証まで)。

## 目的

1. 既存E2E(V1/V2/V5/V8/V11/V12)を**localモード**で回すプロファイルを追加
2. **ネットワーク遮断(seatbelt)下での完走**を自動化する薄いラッパー
3. simul-benchへローカル段(llama翻訳・Kokoro TTS)を追加しcloud/local A/Bを可能に

## 対象ファイル

- `scripts/e2e/run.ts` — localプロファイル対応(下記)
- 新規 `scripts/e2e/offline.sb` — seatbeltプロファイル(PM検証済みの内容を使う。下記)
- `package.json` — `"test:e2e:local"` と `"test:e2e:local:offline"` を追加
- `scripts/experiments/simul-bench.ts` — ローカル段の追加
- `docs/SPECS.md` — §S20へ S20-9〜S20-11 追記
- 必要なら `scripts/e2e/lib/dev-app.ts`(env伝搬は既にspread対応。最小変更で)

## S20-9: E2E localプロファイル

- `JIDO_E2E_PROFILE=local` のとき run.ts は:
  - dev-appへ `JIDO_PROCESSING_MODE=local` を伝搬(spawn envに追加)
  - **翻訳チェックのSKIP禁止**: 現行の `ollamaAvailable` によるV1/V2翻訳SKIPは
    localプロファイルでは適用しない(ローカルllamaが正であり、無ければ❌)。
    事前条件チェックとして `config.localLlm.serverBin`/`modelPath` の存在を検査し、
    無ければ明確なメッセージで即failさせる(SKIPにしない)
  - 追加チェック **[LOCAL] llmEngine**: AppStatus.llmEngine が `config.localLlm.label` と
    一致すること(=OpenAI/Ollamaへ縮退していない)
  - 追加チェック **[LOCAL] live=simul**: V8/V12のlive開始後、デバッグ状態でliveエンジンが
    simulであること(debugServerが返す状態にエンジン種別が無ければ、AppStatusへの追加では
    なく**debugServerのDebugState**へ載せる。rendererへ新規情報を渡さないこと)
  - チェック名はプレフィックス `[local]` を付けてcloud結果と区別
- プロファイル未指定時の挙動は**完全不変**(cloud E2Eの結果に影響ゼロ)
- npm script: `"test:e2e:local": "JIDO_E2E_PROFILE=local tsx scripts/e2e/run.ts"`

## S20-10: オフライン完走ラッパー

- `scripts/e2e/offline.sb`(PMがこの内容で動作検証済み。そのまま使う):

```
(version 1)
(allow default)
(deny network-outbound)
(allow network-outbound (remote ip "localhost:*"))
(allow network-outbound (remote unix))
```

- `"test:e2e:local:offline": "sandbox-exec -f scripts/e2e/offline.sb sh -c 'JIDO_E2E_PROFILE=local JIDO_E2E_OFFLINE=1 tsx scripts/e2e/run.ts'"`
- `JIDO_E2E_OFFLINE=1` のとき run.ts は冒頭で**外部到達不能の自己証明**を行い、結果に
  `[offline] external egress blocked` チェックとして記録する:
  `fetch('https://api.openai.com/v1/models', {timeout 3s})` が**失敗すること**を確認
  (成功したらオフライン証明にならないので❌)。あわせてloopbackの whisper ポートへの
  到達性(起動後)は通常チェックが担う
- 注意: seatbelt下ではElectron/依存の外部通信が全てエラーになるが、これで**アプリが
  クラッシュ・ハングしないこと自体が検証対象**。既存コードに「外部fetch失敗で
  throwが上へ抜ける」箇所を見つけたら、握りつぶさず内容を報告(修正は指示を待つ)

## S20-11: simul-bench ローカル段

`scripts/experiments/simul-bench.ts` に追加(既存のcloud段は不変):

- **llama翻訳 first-token / 全文**: `JIDO_PROCESSING_MODE=local` 相当で `getLlm(true)` し
  ja→en・en→ja・ja→zh の3方向×3回、first-token msと全文msを表示(R23: zh含む)
- **Kokoro TTS**: `KokoroTts.synthesize` で1文(ja/en/zh)×3回、msと音声秒を表示
- **メモリ実測**: 計測後に whisper-server×2 / llama-server / 自プロセスのRSSを
  `ps -o rss=` で取得しMB表示(プロセス特定はポートのlsof等でなくpid管理があるものは
  そこから。無いものは `pgrep -f` で可)
- cloud段(OpenAI/Cartesia)はキーが無ければ従来どおりSKIP

## テスト(ユニットで担保できる範囲)

- run.tsのプロファイル分岐が純関数に切り出せるなら切り出してテスト
  (例: `resolveE2eChecks(profile)` が localで翻訳SKIP不可+追加チェックを返す)。
  困難なら乾式(`tsc`+実行せずimport)で可。E2E実走はPM
- 既存 `npm test` 全緑維持

## 受け入れ条件

1. `npm test`・`npm run typecheck` 緑
2. `npm run test:e2e` (cloudプロファイル)の挙動・チェック集合が不変であることをdiffで説明できる
3. SPECS.md §S20-9〜S20-11 追記
4. **実行はしない**: test:e2e系・simul-bench・sandbox-exec(PMが実施)

## 禁止事項

- キャプチャ層・音声経路・8299/8178/8179/8180のポート構成変更
- rendererへの新規情報伝搬(デバッグ情報はdebugServer経由)
- git commit
