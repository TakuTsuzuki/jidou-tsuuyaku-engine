# T121: APIキーとクラウド活性のSSoT(relay構成のfail-closed)

**発行**: PM(Claude) 2026-08-26 / **実装**: Codex CLI(`gpt-5.6-sol`) / **wave**: [T113](T113-ssot-refactor-wave.md)

## 0. なぜ(CORE-0b)

**(a) APIキーの真実が3層+直読み8箇所**: settings.json / .env / `process.env.OPENAI_API_KEY`。
Commercial relay構成は起動時に一度だけ`delete process.env.OPENAI_API_KEY`(index.ts:486)するが、
`saveSettings()`は毎回`applyToEnv()`(settings.ts:94,119-124)でenvへ書き戻す。旧Personal設定の
キーが残る端末では、議事録フォルダ選択(listen.ts:1743)等の**無関係な設定保存でキーが復活**し、
relayを迂回したOpenAI直叩き(live.ts:240縮退、consecutive.ts:302等)が静かに発生する=
S39「provider keyを端末から使わない」の破れ(課金一元化の毀損)。

**(b) クラウド活性の真実が2系統**: `CloudHealthMonitor.isActive()`は**envキー必須**
(shared/cloudHealth.ts:57)+relay構成ではmonitor自体が未起動(index.ts:809-813のelse分岐のみstart)。
`AutoSttProvider.start`(stt/index.ts:33-45)は`isCloudSttActive()`しか見ないため、
relay構成では`decideSttEngine`が常にwhisperを返し、**注入されたrelay cloudProviderへ到達する経路が
コード上存在しない**(relayのクラウドSTTが動くのは(a)のバグ経由のみ、という倒錯依存)。

## 1. 対象ファイル(これ以外を変更しない)

| 種別 | パス |
|---|---|
| 新規 | `src/main/credentials.ts`(providerキーの単一取得口) |
| 変更 | `src/main/settings.ts`(applyToEnvの廃止 or credentials経由化) |
| 変更 | `src/main/index.ts`(486付近のdelete、cloudHealth起動分岐、relay活性の配線) |
| 変更 | `src/main/cloudHealth.ts` / `src/shared/cloudHealth.ts`(hasApiKey入力の供給元差し替え) |
| 変更 | `src/main/pipeline/stt/index.ts`(cloudActive入力を構成対応の単一関数へ) |
| 変更 | env直読み8箇所: `src/main/pipeline/llm.ts` / `src/main/pipeline/tts/index.ts` / `src/main/pipeline/stt/openaiSpeech.ts` / `src/main/speak/consecutive.ts` / `src/main/speak/live.ts` ほかgrepで全数列挙すること |
| テスト | `tests/`該当(cloudHealth/settings/stt系) |

## 2. 仕様ID / 関連CORE / 関連AP

S39(relay構成の課金一元化。T99のtoken非露出と同系列)/ S32-1/S32-2(クラウド縮退)/ R25(クラウドSTT主経路)。
CORE-0(直読み8箇所はクラス)/ CORE-6(縮退方向はfail-open=ローカル継続、キー流出方向はfail-closed)。

## 3. 設計指示(界面原則: T113 §2)

1. `credentials.ts`に`getOpenAiApiKey(): string | null`(名称は任意)を1つ置き、
   **relay構成(commercial edition+relay configured)では常にnullを返す**。
   全消費者(直読み8箇所)をこのgetter経由に置換する。`process.env.OPENAI_API_KEY`の
   読み書きはcredentials.ts(と.env取り込み)以外で禁止——守りテストで固定する。
2. `applyToEnv`は廃止が第一候補(settings→envの写像自体が二重管理)。.env直読み等の互換で
   必要なら「envは初期値、以後の正はsettings」でcredentialsが両方を見る形にし、
   **saveSettingsがenvへ書き戻す経路は必ず削除**する。E2E逃がし弁(JIDO_*)は現状維持。
3. クラウド活性は`isCloudSttActive()`の内側で構成分岐する:
   Personal系=CloudHealthMonitor(キー有無はcredentials経由)、
   Commercial relay系=relayの活性(既存の`relay.available()`相当)を参照。
   呼び出し側(stt/index.ts等)は分岐を知らない(単一関数)。
4. relay構成でのSTTエンジン決定が`cloudProvider`へ到達すること(D-2の解消)。
   `decideSttEngine`の純関数性は保つ(入力を増やすのは可)。

## 4. 受け入れ条件

- 新規テスト(describeにS39/S32):
  1. relay構成でsaveSettings相当を実行してもgetterがnullのまま(red→green)
  2. relay構成+relay活性でSTTエンジン決定がcloudProvider(openai系)に到達する(red→green)
  3. relay非活性(WS断)ではwhisper縮退(S32非退行)
  4. Personal構成: キーあり+オンライン=cloud、キーなし=local(非退行)
  5. 守りテスト: `process.env.OPENAI_API_KEY`への参照がcredentials.ts(+許可リスト)以外に無いことをgrepで固定
- `npm test` / `npm run typecheck` 緑。relay実測(staging)はPM残作業。

## 5. 文書

SPECS/ANTIPATTERNS変更禁止。最終報告にS39系仕様文更新案+ANTIPATTERNS追記案
(症状: 設定保存で削除済みキーが復活)を含める。
