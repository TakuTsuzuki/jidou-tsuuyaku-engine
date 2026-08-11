# 仮想マイク回帰ベンチ

仮想マイク(NinjaMic 16ch)へlive通訳シナリオを流し、アプリ内部のflowと、別プロセスで録音した仮想マイク入力の両方を突き合わせます。QuickTimeで録音ボタンを押す操作は不要です。

S30-14までは BlackHole 16ch との A/B 比較でしたが、ドライバ選定は NinjaMic で決着し BlackHole は同梱・開発機ともに撤去したため、単独ドライバの回帰ベンチへ縮小しました。

## ビルドと実行

ネイティブ録音CLIだけを手動ビルドする場合:

```bash
mkdir -p vendor/bin
swiftc -O scripts/audio-record.swift -o vendor/bin/audio-record
```

ベンチは必要なSwiftヘルパーが未生成またはソースより古ければ同じ`swiftc -O`で自動ビルドします。NinjaMic 16chとローカルWhisperモデルを導入したmacOS実機で実行してください。

```bash
npm run test:e2e:vmic
```

実オーディオデバイスを使うため、sandbox内では実行しません。ポート8299が使用中、仮想マイクが未列挙、モデル／Whisperがない場合は理由を表示してexit 2になります。

## 判定

次をすべて確認します。

- liveで`rtAudioBytes`が増え、OFF後にidleへ戻る
- rendererが実際に出力へpushしている(`flow.workletPushed>0`＝`routedToMeeting`)
- 別プロセス録音WAVにRMS有音窓が1つ以上ある
- `/state`の新規`me/ja final`が取得でき、フィクスチャ由来の語(`予算`|`レビュー`)を含む
- 録音WAVをローカルWhisperへかけ、英訳キーワード`budget`、`review`、`friday`のうち2つ以上を含む(LLM訳の言い回し揺らぎを許容)

`underruns`はレポートに残すだけで、ここではゲートしません(負荷依存で0〜5回振れるため)。絶対品質のゲートは`npm run test:e2e:soak`の領分です。

全項目が揃えばexit 0、シナリオ失敗はexit 1です。結果表を標準出力へ表示し、`scripts/e2e/reports/<timestamp>/`に次を残します。

- `report.json`: デバイス列挙、全フェーズのflow、経路状態、segments、RMS窓、転写、エラー
- `NinjaMic 16ch.wav`: QuickTime相当の別クライアント録音
- `*.stt.wav` / `*.stt.txt`: Whisper用16kHz mono変換と転写

録音CLI単体のデバイス不要WAVヘッダ確認は次で行えます。

```bash
mkdir -p scripts/e2e/reports
vendor/bin/audio-record --self-test-wav scripts/e2e/reports/audio-record-self-test.wav
```
