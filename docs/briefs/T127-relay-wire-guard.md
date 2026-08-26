# T127: relayワイヤ境界の防御統一(payload検証・ws_url検証・queue上限)

**発行**: PM(Claude) 2026-08-26 / **実装**: Codex CLI(`gpt-5.6-sol`) / **wave**: [T113](T113-ssot-refactor-wave.md)

## 0. なぜ(CORE-0b)

engine⇔kakigori-server境界の防御が非対称:

1. **受信イベントの無検証キャスト**: `client.ts`はtype名allowlist+seq検証のみで、payload構造は
   `event as unknown as RelaySttResult`。サーバ側のフィールド改名が型エラーにならず実行時に
   静かに壊れる(text undefined→空文字起こし)。
2. **`ws_url`の未検証**: `http.ts:75-78`はJSONを盲目キャストし、`client.ts:134-140`は
   ws_urlのhttps/origin検証なしに`Authorization: Bearer`付きで接続する。checkout URL
   (https+ホストallowlist)やlegal URL(同一origin)には厳格な検証があるのに、
   **同クラスの「サーバ返却URLへ機微情報を送る」経路だけ未検証**(CORE-0)。
3. **未送信音声の真実が2層**: coordinator層の`RelayEpochPcmQueue`は破棄規律を持つが、
   client内部`queued`は再接続待ちの間**無制限に蓄積し全量replay**(client.ts:73,181)。
   `RelaySequenceTracker.payloadBySeq`もsession生涯保持でメモリ単調増加。

## 1. 対象ファイル(これ以外を変更しない)

| 種別 | パス |
|---|---|
| 変更 | `src/main/commercial/relay/protocol.ts`(受信payloadのdecoder/検証関数を追加) |
| 変更 | `src/main/commercial/relay/client.ts`(検証適用・ws_url検証・queue上限) |
| 変更 | `src/main/commercial/relay/http.ts`(RelaySessionReference等の応答検証) |
| 変更禁止 | `src/main/commercial/relay/coordinator.ts`(EpochPcmQueueの規律は正。合わせる側はclient) |
| テスト | relay系テスト(既存fixtureパターンに従う) |

## 2. 仕様ID / 関連CORE / 関連AP

S39系(relay)。wire契約の正本はkakigori-server側`docs/contracts/`(OpenAPI/AsyncAPI v1)——
**契約を変更しない**。engine側は契約が言うものだけを受け入れる防御を足す。
CORE-0(URL検証・payload検証のクラス統一)/ CORE-1(検証追加がSTT結果配送を遅延させない)/
CORE-6(検証失敗はprotocolFailure→既存のローカル縮退へ倒す。fail-closedで会議は継続)。

## 3. 設計指示(界面原則: T113 §2)

1. 受信イベントごとに**軽量decoder**(必須フィールドの型検証。zod等の新規依存は追加しない——
   手書きの`isRecord`+フィールド検証で十分)を`protocol.ts`に置き、`client.ts`のキャストを
   全数置換する。検証失敗は既存のprotocolFailure経路(→stop→ローカル縮退)へ。**中立語彙のまま**
   (製品概念を持ち込まない)。
2. `ws_url`は「https(またはwss)+APIサーバと同一origin(もしくは設定で許可されたorigin)」を
   検証してから接続する。checkout URL検証(`validateCheckoutUrl`)と同じ思想・同じ置き場の関数形。
   HTTP応答(`RelaySessionReference`)のprotocol_versionも受信時に検証する。
3. client内部`queued`に上限(バイト or 秒。coordinator層の破棄規律と同じ思想の値をconfigへ)を
   設け、超過分は古い方から破棄+gap記録(coordinatorの`RelayEpochPcmQueue`と同じ語彙で)。
   `payloadBySeq`はサーバack(または再送ウィンドウ)を超えた分を破棄する。
   既存の再送・seq検証セマンティクスを壊さない。

## 4. 受け入れ条件

- 新規テスト(describeにS39系ID):
  1. フィールド欠落したstt_resultイベントが黙って空文字起こしにならず、protocolFailureへ倒れる(red→green)
  2. `ws_url`がhttp・別originのとき接続せずエラー(red→green)
  3. 長時間切断相当でqueueが上限を超えず、超過が破棄+gap記録される(red→green)
  4. 正常系のstt_result配送・再送・seq検証の非退行(既存テスト緑)
- `npm test` / `npm run typecheck` 緑。staging実測はPM残作業。

## 5. 文書

SPECS/ANTIPATTERNS変更禁止。契約(root/server)も変更しない。最終報告に
「契約から機械生成すべきdecoder一覧」(Phase 2のcodegen候補)を含める。
