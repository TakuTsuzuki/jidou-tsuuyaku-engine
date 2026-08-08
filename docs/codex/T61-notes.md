# T61 W1/W2 実装ノート

根拠設計: `docs/DESIGN-THREE-AGENTS-V9.md`

## 変更概要

- W1: 指定した実入力デバイスをCoreAudio HALで直接取り込む`audio-feed`を追加する。
  inputGain、EpiAgent準拠のステートフル線形リサンプル(入力ネイティブレート→24kHz)、
  700ms holdの任意InputGate(閉時は同尺ゼロ)、PCM16 little-endianの480サンプル即時出力を担う。
- W2: `VoiceAgent`が`audio-feed`を管理し、stdout断片を480サンプル境界へ再結合して
  Realtimeセッションへ24kHz PCM16を直接送る。異常終了時は1秒後に再起動し、最大6回/分で
  暴走を抑止する。live開始時はBH16切替前の実マイク名を保持して直接指定するため、
  その後に既定入力がBH16へ変わっても取込先は変わらない。
- liveの受信音声→renderer再生、再接続、言語切替、simul分岐、BH16ルーティングは維持する。
  送信側のS8-17起動時バッファ/追い付き投入、liveのフェーズ開閉、main側InputGate配線、
  rendererマイクフレームのlive消費、FlowMonitorのlive送信側警告は撤廃する。
- renderer由来のマイクフレームはidleのme書き起こしとrecordingの逐次通訳では従来どおり使う。
  逐次Realtimeの24kHz送信差し替えは本タスクのスコープ外とする。

## E2Eの扱い

既存V8はrendererから注入したマイクフレームがlive送信経路へ入ることを前提としている。
W1/W2後のS-Vは指定実デバイスを`audio-feed`が直接取り込むため、その注入はS-Vへ到達せず、
本タスクではV8の失敗を期待結果として扱う。

W4で、BH16等の実在入力デバイスへ既知音声を流して`audio-feed`→Realtime→BH16再生を検証する
ネイティブ経路E2EをV12として追加し、V8の役割を移行する。

## Codex実行環境での検証結果

- `npm test`: 44 files / 366 tests すべて成功
- `npm run typecheck`: 成功
- `npm run build`: 成功
- `swiftc -O scripts/audio-feed.swift -o vendor/bin/audio-feed`: sandbox外cacheを避けるため
  `CLANG_MODULE_CACHE_PATH=/private/tmp/...` を付けて成功。生成物はarm64 Mach-O
- audio-feed単体スモーク: 実行環境の`audio-setup status`が`devices: []`で、
  `BlackHole 16ch` を列挙できず0 byteで終了。実機での9600 byte確認が残る
- dev V3: 指定の`npx tsx` はtsxのIPC socket作成が`EPERM`、`node --import tsx`での
  代替実行はViteの`::1:5173` listenが`EPERM`となり、sandboxのソケット制限で未実施
