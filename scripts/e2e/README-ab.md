# 仮想マイクA/B自動比較

BlackHole 16chとNinjaMic 16chへ同じlive通訳シナリオを流し、アプリ内部のflowと、別プロセスで録音した仮想マイク入力の両方を比較します。QuickTimeで録音ボタンを押す操作は不要です。

## ビルドと実行

ネイティブ録音CLIだけを手動ビルドする場合:

```bash
mkdir -p vendor/bin
swiftc -O scripts/audio-record.swift -o vendor/bin/audio-record
vendor/bin/audio-record --help
```

A/Bパイプラインは必要なSwiftヘルパーが未生成またはソースより古ければ同じ`swiftc -O`で自動ビルドします。BlackHole 16ch、NinjaMic 16ch、ローカルWhisperモデルを導入したmacOS実機で実行してください。

```bash
npm run test:e2e:ab
```

実オーディオデバイスを使うため、sandbox内では実行しません。ポート8299が使用中、両ドライバのどちらかが未列挙、モデル／Whisperがない場合は理由を表示してexit 2になります。

## 判定

各ドライバについて、次をすべて確認します。

- liveで`rtAudioBytes`が増え、OFF後にidleへ戻り、`underruns=0`
- rendererの`flow.routed=true`（`routedToMeeting`相当）
- 別プロセス録音WAVにRMS有音窓が1つ以上ある
- `/state`の新規`me/ja final`が取得でき、両ドライバ間で正規化一致または編集距離比0.2以下
- 録音WAVをローカルWhisperへかけ、英訳キーワード`budget`、`review`、`friday`をすべて含む

全項目が揃えばexit 0、比較またはシナリオ失敗はexit 1です。結果表を標準出力へ表示し、`scripts/e2e/reports/<timestamp>/`に次を残します。

- `report.json`: デバイス列挙、全フェーズのflow、経路状態、segments、RMS窓、転写、エラー
- `BlackHole 16ch.wav` / `NinjaMic 16ch.wav`: QuickTime相当の別クライアント録音
- `*.stt.wav` / `*.stt.txt`: Whisper用16kHz mono変換と転写

録音CLI単体のデバイス不要WAVヘッダ確認は次で行えます。

```bash
mkdir -p scripts/e2e/reports
vendor/bin/audio-record --self-test-wav scripts/e2e/reports/audio-record-self-test.wav
```
