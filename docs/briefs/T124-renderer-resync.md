# T124: renderer再同期の対称化(push/pullを同じ不変条件に通す)

**発行**: PM(Claude) 2026-08-26 / **実装**: Codex CLI(`gpt-5.6-sol`) / **wave**: [T113](T113-ssot-refactor-wave.md)

## 0. なぜ(CORE-0b)

mainとrendererの状態同期で、pull(再読込時の初期取得)がpush経路の不変条件を通らない:

1. **STATUS**: push経路(App.tsx:186-194)は`transcriptAfterListeningChange`+`prevListening.current`
   更新を持つが、pull(`getStatus()`)は`setStatus`のみ。会議中の⌘R再読込(main自身がindex.ts:322で
   案内する操作)後、**最初のSTATUS push(listeningと無関係な更新でも)がfalse→true遷移と誤認され、
   再読込後に積んだ字幕を全消去**する。
2. **SPEAK_STATE / LIVE_MINUTES にpullが無い**: 再読込時`speakState`は`{phase:'idle'}`初期化。
   mainがlive中でもヘッダートグルOFF・SpeakBarはidle表示になり、**「生声が相手に届かない区間の
   可視化」(R19)が崩れる**。STATUS_GETのコメント(ipc.ts:67-69)が示すレース対策思想が、
   同じ性質の他チャンネルに未適用(CORE-0)。

## 1. 対象ファイル(これ以外を変更しない)

| 種別 | パス |
|---|---|
| 変更 | `src/shared/ipc.ts`(pull用チャンネル定数の追加。IPCチャンネルはここのみ=コード規約) |
| 変更 | `src/renderer/src/App.tsx`(STATUS/SPEAK_STATE/LIVE_MINUTES購読・初期化部**のみ**。billing配線部はT123の領分、変更禁止) |
| 変更 | `src/main/index.ts`(handler登録+did-finish-loadでの再announce) |
| 変更可 | `src/main/speak.ts`(現在stateの取得口が無い場合、公開getter追加の最小変更) / `src/main/listen.ts`(liveMinutes現在値の取得口。最小変更) |
| 変更可 | `src/preload/index.ts`(pull APIの公開。M2R許可リストは`Object.values(IPC.M2R)`導出を崩さない) |
| テスト | 該当テスト(transcriptTimeline系・preload/ipc系) |

## 2. 仕様ID / 関連CORE / 関連AP

S43-5(録音開始遷移=新しい会議)/ R19(送出状態の可視化)/ ipc.ts STATUS_GETコメントの設計意図。
CORE-0(STATUS_GETのレース対策を同クラス全チャンネルへ)。

## 3. 設計指示

1. **pull結果もpushと同一のハンドラを通す**: STATUS受信処理を1関数化し、
   `getStatus()`の結果も同じ関数で処理する(`prevListening`更新を含む)。
2. SPEAK_STATE / LIVE_MINUTES に対称のpull(`SPEAK_STATE_GET`等)を追加し、renderer初期化時に
   取得する。または(実装が単純なら)did-finish-loadでmainが**全状態を再announce**する方式でもよい
   ——どちらか1方式に統一し、選ばなかった方式を部分的に混ぜない。
3. 再announce方式を選ぶ場合も、pushの到着順で不変条件が壊れないこと(初期値と実announceの間に
   通常pushが割り込むケースをテストで固定)。

## 4. 受け入れ条件

- 新規テスト:
  1. 「listening=true状態でpull→listeningと無関係なSTATUS push」で字幕が消えない(red→green)
  2. live中の再読込相当(初期化→pull)でspeakStateがliveになる(red→green)
  3. 通常の録音開始遷移(false→true)では従来どおり字幕がリセットされる(S43-5非退行)
  4. preloadの許可リストが定義から導出されたまま(手書きリスト化しない)
- `npm test` / `npm run typecheck` 緑。実UI確認(⌘R)はPMが統合時に実施。

## 5. 文書

SPECS/ANTIPATTERNS変更禁止。最終報告にSPECS更新案(pullチャンネルの仕様行)を含める。
