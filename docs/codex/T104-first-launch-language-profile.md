# T104: 初回起動の言語profile・候補管理・安全な言語切替

> **SUPERSEDED (2026-08-22)**: 3 step wizard、57言語候補管理、profile/capabilityでStartを止める方針は
> [言語設定V2](../../../docs/product/LANGUAGE-SETTINGS-V2.md)と[実装plan](../../plan.md)に置き換えられた。
> 本書は履歴参照に限り、新規実装へ使わない。

**発行**: 2026-08-20 / **最終更新**: 2026-08-21 / **状態**: 最終独立監査 GPT 3/3 + K3 GO（BLOCKER 0 / P1 0）・TDD着手可・実装/実音声評価未着手 / **実装方式**: TDD / **edition**: Personal・Commercial共通

## 0. この文書の位置づけ

これは、初回起動から日常の言語管理、会議中の安全な切替までを実装者判断なしで作るためのpacketである。
仕様の優先順位は次のとおり。

1. root `docs/product/PRODUCT-SPEC.md` P-11
2. root `docs/product/LANGUAGE-SUPPORT-SPEC.md`
3. root `docs/product/USER-JOURNEYS.md` J-00
4. engine `docs/REQUIREMENTS.md` R26 / V13
5. engine `docs/SPECS.md` S1-1 / S2-1(v5) / S11-4〜S11-9
6. engine `docs/DESIGN-UI-COCKPIT-V2.md` §13
7. 本文書（対象ファイル、型、TDD順、停止条件）

齟齬時は上位を正とし、暗黙fallbackや互換名目の二重状態を足さずPMへ報告する。server、root API契約、
capture実装を変更する必要が生じた場合も同様に停止する。

T104はprofile/controller/UIをpair graph consumerとして実装する。57 target metadata、公式外candidate registry、
品質harness、`language-capabilities.json`、韓国語のroot契約/server/provider expansionはT105/T106が所有する。
T104のpure/componentは4言語fixtureで先行可能だが、57言語検索・品質badgeの完成はT106 green後である。

## 1. 完成時のユーザー体験

### 1.1 新規利用者

アプリを初めて開くと、Personal/Commercialで同じ3 step wizardが出る。

1. 自分が主に話す言語を選ぶ
2. 仕事や会話で使う言語をcheckboxで選ぶ
3. 具体的な既定の相手言語、初期mode、双方向の通訳方向を確認する

完了後、既存の権限・音声診断・edition固有cloud準備へ進む。保存に成功するまで会議は開始できない。
OS localeは候補の事前選択だけで、利用者の確認に代わらない。

### 1.2 日常利用者

Headerの常設2 selectには設定済み言語だけが出る。modeはHeaderへ表示せず、設定の「言語」節で言語をいつでも追加・削除できる。
設定編集は候補と次回既定だけを変え、会議中のpairを勝手に変えない。会議中のpair変更はHeaderの
明示操作だけで、録音と議事録を継続しながら安全なphrase境界で反映する。

### 1.3 初版でautoを出さない理由

現行`meetingLang=auto`は2つの意味を混同している。

- remote音声を自動認識する
- my音声の通訳先（具体値が必要）

後者はengine/serverとも英語へ暗黙fallbackする。UIはそれを説明せず、中文を使う利用者でも英語音声を
送出し得る。T104は新profileから`auto`を排除し、相手言語を具体値にする。旧autoはmigration入力としてだけ
読み、具体値の再確認なしに会議を始めない。

将来autoを戻す場合は別taskで、`remoteRecognitionLanguage`と`myOutputLanguage`を型・OpenAPI・relay policyへ
分離し、使用言語subsetのprovider/意味ゲートをcontract testで証明する。検出結果だけで通訳先を変えない。

## 2. Scope

### 2.1 対象

- rootの検証済みpair graphから生成したcatalog consumer、profile型、parser、migration、検索/option導出
- main settingsのruntime validation、hydrate判定、原子的commit
- main所有`LanguageController`のdesired/runtime、snapshotRevision、activeEpoch状態
- first-launch wizard、Settingsの言語節、Header候補とstatus
- active languageをprofileから外す「次回から」挙動
- 既存S11 live切替のactiveEpoch/失敗表示/PCM epoch補強
- append-only言語変更eventとexport表示
- Personal/Commercial parity、a11y、fresh/upgrade/E2E

### 2.2 対象外

- provider/root contractへ新言語を追加する作業（T105）
- providerが宣伝する任意言語数の表示
- UI locale/localizationの選択
- auto認識の再提供。OpenAPI/AsyncAPI/Serverの`ko`追加はT105だけがcontract-firstで行う
- capture format、AudioJournal保存則、課金cadence、T102の意味変更
- 過去transcript/translationの削除や全件再翻訳

## 3. 禁止事項と停止条件

- server配下、root contracts、driverへ変更を広げない。T105 packetと同時実装する場合もtask境界を分ける。
- `Lang`を`string`へ緩めない。catalog未登録IDをrendererで受理しない。
- Header内に言語配列/labelを再定義しない。
- profile未hydrate時にrenderer既定`auto/ja`で開始しない。main側gateを省略しない。
- `meetingLang=auto ? 'en' : meetingLang`、`?? 'en'`等の通訳先fallbackを残さない。
- 設定checkbox変更を`setListenLangs`へ直結しない。
- rendererのlocal stateを保存/適用成功の正にしない。
- active pair変更を複数のfire-and-forget IPCへ分割しない。
- 旧activeEpochのPCM、callback、WS ready、翻訳/TTS応答を新epochへ適用しない。
- capture、AudioJournal、議事録を言語切替のために停止・破棄しない（CORE-2）。
- 既存のT102 cadence、quota availability reducer、simul非自動再開を変更しない。
- 既存testを削除・弱体化しない。S1-1/S2-1/R23で明示置換した旧auto期待だけ、新IDを残して移行できる。
- `git add -A` / `git add .` / commitは行わない。

## 4. 対象ファイル

実装前に同等ファイルを再確認し、重複を作らない。推奨配置:

| 層 | 対象 | 責務 |
|---|---|---|
| shared | `src/shared/languageCatalog.ts`（新規） | 生成済みrelease catalog/pair graphのreader、型/label/endonym/検索/順序。手書き配列禁止 |
| shared | `src/shared/languageProfile.ts`（新規） | parser、invariant、migration、header options、pure reducer |
| shared | `src/shared/types.ts` | `LanguageProfileV1`、snapshot/command/result、settings型 |
| shared | `src/shared/ipc.ts` | 必要最小のcommit/snapshot push。既存SETTINGS経路を使うならtyped subcommand化 |
| main | `src/main/settings.ts` | raw JSON検証、migration、future schema保護、原子的保存 |
| main | `src/main/languageController.ts`（新規推奨） | desired/runtime/snapshotRevision/activeEpoch/switch phaseの唯一owner |
| main | `src/main/index.ts` | IPC配線、hydrate/listen-start gate、status push |
| main | `src/main/listen.ts` | activeEpoch境界、backfill、session log event。capture入口は変更しない |
| main | `src/main/speak.ts`、`src/main/speak/*` | phase別の切替境界、旧target出力cancel |
| relay | `src/main/commercial/relay/coordinator.ts` | activeEpoch付きpending PCM、stale ready拒否。T102意味不変 |
| relay | `src/main/commercial/relay/protocol.ts`、`http.ts` | session producerの入力を具体言語pairへ絞り、runtimeで`auto`を拒否 |
| renderer common | `components/LanguageSetupRoute.tsx`（新規） | 専用in-window routeの3 step wizard |
| renderer common | `components/LanguagePreferencesFields.tsx`（新規） | Wizard/Settings共通fieldset |
| renderer common | `HeaderBar.tsx` | optionsをpropsで受ける。独自配列削除、status表示 |
| renderer common | `SettingsModal.tsx` | 言語節とfocus target。active変更は行わない |
| renderer common | `App.tsx`または専用hook | hydrate/snapshot描画、command dispatch。main snapshotが正 |
| style | `src/renderer/src/style.css` | in-window setup route/step/error/200% zoom。既存token使用 |
| test harness | `package.json`、lockfile、`vitest.config.ts`、`playwright.config.ts`、`tests/e2e/sharedUiParity.e2e.ts` | `.tsx`/jsdom収集とshared UI parity runner。production fixture混入をfail closed |
| log/history | `src/main/sessionLog.ts`、関連shared/history | language epoch追記・fold/export |
| tests | 下記TDD表 | pure→component→integration→E2E |

`src/main/audio/ingest.ts`とAudioJournal本体は変更禁止。PCMへactiveEpochを関連付けるのはrelayへ渡すenvelope/
coordinator側で行い、journalの保存則を変えない。

## 5. 正本となる型

### 5.1 Catalog consumer

```ts
// target fixture。productionはroot manifestから生成し、rendererで手書きしない。
export const KNOWN_LANGUAGE_IDS = ['ja', 'en', 'zh-Hans', 'ko'] as const
export type KnownLanguageId = (typeof KNOWN_LANGUAGE_IDS)[number]
export type ProductLanguageId = KnownLanguageId

export type ProfileLanguageId = KnownLanguageId

export interface ListedLanguage {
  readonly id: KnownLanguageId         // well-formed BCP 47; likely-subtag minimization禁止
  readonly labelJa: string             // pinned CLDR generated
  readonly endonym: string
  readonly searchAliases: readonly string[]
  readonly status: 'listed'
}

export interface KnownLanguageTombstone {
  readonly id: KnownLanguageId
  readonly labelJa: string
  readonly endonym: string
  readonly status: 'suspended' | 'retired'
  readonly disposition:
    | { reason: 'quality_regression'; newSession: 'blocked'; existingSession: 'finish_current'; reconnect: 'blocked' }
    | { reason: 'security_or_harm'; newSession: 'blocked'; existingSession: 'global_incident_stop_required'; reconnect: 'blocked' }
    | { reason: 'retired'; newSession: 'blocked'; existingSession: 'finish_current'; reconnect: 'blocked' }
}

export interface AvailableCapability {
  readonly source: KnownLanguageId
  readonly target: KnownLanguageId
  readonly mode: 'listen' | 'consecutive' | 'simultaneous'
  readonly path: 'local' | 'direct' | 'relay'
  readonly providerSnapshot: string
  readonly evidenceId: string
  readonly status: 'release_available' | 'business_verified'
}
```

上記4値はtarget fixtureの例で、productionの`KNOWN_LANGUAGE_IDS`はJSON Schemaで検証済み57件manifestから生成する。
profileはunbranded `ProfileLanguageId=KnownLanguageId`を保存し、whole-profile validatorがcurrent editionでの
any practical mode/pathの往復availableを検査する。exact mode/pathのopaque値は会議開始/Header/mode変更時の
`RunnableCapabilitySelection`だけであり、profile ID単体へcontext依存brandを付けない。
`ProductLanguageId`を任意stringとして受理せず、IPC/main/session producerはcatalog membershipと用途別available predicateを毎回検証する。
`KnownLanguageTombstone`は既存profile/active pinの説明専用で、新規optionには出さない。T105が
`ProductLanguageId`、`WireLanguageCodeV1`、`WireMeetingLanguageV1`、`ProviderDetectedLanguage`とadapterを生成し、
`zh-Hans <-> wire zh`をその境界だけに閉じる。

displayは日本語UIなら`日本語`、`英語 / English`、`中国語（簡体字） / 简体中文`、`韓国語 / 한국어`。
候補が増えてもHeader/Settingsへ配列を複製しない。一般UIには57 targetのlisted metadataと、
current primaryとの往復`release_available|business_verified`能力を渡す。
check可能なのは往復availableな言語だけで、公式外`reference_candidate/evaluating`は0件、
`suspended/retired`は既存profileのtombstoneとしてだけ渡す。

### 5.2 Profile

```ts
export interface LanguageProfileV1 {
  readonly schemaVersion: 1
  readonly catalogRevision: string
  readonly catalogManifestSha256: string
  readonly status: 'complete'
  readonly primaryLanguage: ProfileLanguageId
  readonly enabledLanguages: readonly ProfileLanguageId[]
  readonly defaultMeetingLanguage: ProfileLanguageId
}

export interface LanguageProfileDraft {
  readonly schemaVersion: 1
  readonly catalogRevision: string
  readonly catalogManifestSha256: string
  readonly primaryLanguage: KnownLanguageId | null
  readonly enabledLanguages: readonly KnownLanguageId[]
  readonly defaultMeetingLanguage: KnownLanguageId | null
  readonly preferredMode: 'listen' | 'consecutive' | 'simultaneous' | null
  readonly confirmedThroughStep: 0 | 1 | 2
  readonly migrationNotice: 'none' | 'legacy_pair' | 'legacy_auto' | 'repair'
  readonly removedLanguageConfirmation: null | {
    readonly previousPrimary: KnownLanguageId
    readonly nextPrimary: ProfileLanguageId
    readonly removed: readonly KnownLanguageId[]
  }
}

export interface LanguageSetupProgressV1 {
  readonly storageVersion: 1
  readonly kind: 'incomplete'
  readonly progressRevision: number
  readonly catalogRevision: string
  readonly catalogManifestSha256: string
  readonly currentStep: 1 | 2 | 3
  readonly draft: LanguageProfileDraft
}

export type LanguageSetupLifecycleCommand =
  | {
      readonly kind: 'save_setup_progress'
      readonly clientSaveSequence: number
      readonly expectedProgressRevision: number
      readonly progress: LanguageSetupProgressV1
    }
  | {
      readonly kind: 'flush_setup_progress'
      readonly throughClientSaveSequence: number
      readonly expectedProgressRevision: number
    }
  | {
      readonly kind: 'retry_language_hydrate'
      readonly failedHydrateGeneration: number
    }
  | {
      readonly kind: 'reset_setup_progress'
      readonly expectedRawSha256: string
    }

export type LanguageSetupLifecycleResult =
  | { readonly kind: 'setup_progress_saved'; readonly clientSaveSequence: number; readonly progressRevision: number }
  | { readonly kind: 'setup_progress_flushed'; readonly throughClientSaveSequence: number; readonly progressRevision: number }
  | { readonly kind: 'hydrate_retry_started'; readonly hydrateGeneration: number }
  | { readonly kind: 'setup_progress_reset'; readonly quarantinedRawSha256: string; readonly progressRevision: 0 }
  | { readonly kind: 'stale_setup_progress'; readonly clientSaveSequence: number; readonly currentProgressRevision: number }
  | { readonly kind: 'stale_setup_progress_reset'; readonly currentRawSha256: string | null }
  | { readonly kind: 'stale_hydrate_generation'; readonly currentHydrateGeneration: number }
  | {
      readonly kind: 'setup_lifecycle_failed'
      readonly operation: 'save' | 'flush' | 'hydrate' | 'reset'
      readonly code: 'write_failed' | 'flush_failed' | 'read_failed' | 'quarantine_failed'
      readonly retryable: true
      readonly progressRevision: number
      readonly hydrateGeneration: number
    }

export type NeedsSetupPayload =
  | { reason: SetupReason; draft: LanguageProfileDraft }
  | {
      reason: 'catalog_policy_blocked'
      draft: LanguageProfileDraft
      blockedLanguages: readonly KnownLanguageTombstone[]
    }

export type LanguageProfileState =
  | ({ kind: 'needs_setup' } & NeedsSetupPayload)
  | { kind: 'ready'; profile: LanguageProfileV1 }
  | { kind: 'future_version'; foundVersion: number }
  | { kind: 'catalog_update_required'; foundRevision: string; currentRevision: string }
  | { kind: 'catalog_integrity_error' }
  | {
      kind: 'setup_progress_corrupt'
      reason: 'malformed_json' | 'schema_invalid' | 'step_invariant' | 'invalid_storage_version'
      rawSha256: string
    }
  | { kind: 'setup_progress_future_version'; foundVersion: number }
  | { kind: 'read_error'; retryable: true }

export type SetupReason =
  | 'fresh_install'
  | 'legacy_pair'
  | 'legacy_auto_requires_target'
  | 'invalid_profile'
  | 'primary_removed_from_catalog'
```

`LanguageSetupProgressV1`はmainだけが所有し、`userData/language-setup-progress.json`へ既存の
temp write + fsync + atomic rename helperで保存する。完成settingsとは別fileだが二重正本ではない。progressは
未完了UI復元専用でStart判定へ使わず、完成`LanguageProfileV1`があれば必ず完成settingsを優先して残存progressを削除する。
rendererはtyped `SAVE_LANGUAGE_SETUP_PROGRESS` / `FLUSH_LANGUAGE_SETUP_PROGRESS` /
`RESET_LANGUAGE_SETUP_PROGRESS` / `RETRY_LANGUAGE_HYDRATE`だけを送り、任意pathを渡さない。
window close/`Command+W`はmain lifecycleがflush ACKまでteardownを遅延し、成功後だけone-shot closeを再発行する。
write失敗時はwindowを維持してsave errorへfocusし、無言のdraft消失を禁止する。`Command+Q`はS30-11を正として
最大8秒のquit guard内でflushを再試行し、失敗/timeoutでも必ず終了する。保存成功通知は出さず、次回hydrateは
直近の保存成功checkpointから再開する。完成profileのatomic commitが成功した
同じcontroller command内でprogressをclearする。commit後clear前にcrashしても、次回hydrateは完成settingsを採用して
残存progressを削除する。

上記4 IPCのpayload/resultは`LanguageSetupLifecycleCommand` / `LanguageSetupLifecycleResult`を唯一のclosed unionとし、
preload/rendererでoptional fieldを寄せ集めた別型を作らない。progress fileがない状態のrevisionは0、最初の保存は1、
以後はmainが成功したatomic renameごとに厳密に+1する。saveは
`progress.progressRevision === expectedProgressRevision + 1`を要求し、main lock内のcurrent revisionとexpectedが違えば
write 0で`stale_setup_progress`を返す。同一senderから同じ`clientSaveSequence`、expected revision、canonical progress bytesを
再送した場合だけresponse loss回収用のidempotent replayとして既存の`setup_progress_saved`を返し、内容が違うsequence再利用は
`stale_setup_progress`とする。

canonical progress bytesは、全object keyをUnicode code point昇順へ再帰sortし、array順を保持してwhitespaceなしで
`JSON.stringify`した結果へLF 1 byteを末尾追加したUTF-8 bytesとする。undefined、NaN、Infinity、lone surrogateはschema errorで
canonicalizeしない。idempotent equalityはこのcanonical bytesのSHA-256 lowercase hex完全一致を使う。corrupt reset用の
`rawSha256`だけはparse/canonicalize前のfile bytesそのものをSHA-256したlowercase hexとする。

rendererはwindowごとに`clientSaveSequence`を1から単調増加させ、saveを最大1本だけin-flightにする。rapid inputは未送信の
最新draftへcoalesceし、先行ACK後に現在revision+1で送る。古いsequence/低いrevisionのACKはdraft、acked revision、close可否を
変更しない。close要求時はその時点の最新draftをsave queueへ載せ、ACK後に同じsequence/revisionでflushする。mainは当該saveの
atomic renameとdirectory fsync完了後だけ`setup_progress_flushed`を返し、rendererはACKがclose要求時の値と完全一致した場合だけ
teardownする。crashがrename前なら旧revision、rename後ACK前なら新revisionを次回hydrateで返し、late ACK/旧window IPCで
復元draftを巻き戻さない。`Command+Q`だけはS30-11の8秒上限を優先する。

`currentStep === draft.confirmedThroughStep + 1`を保存・復元時の必須invariantとする。revision/sequence/generationはsafe integer、
送信sequence/generationは正の値に限る。revision 0はfile不在だけを表し、persisted progressは1以上を必須とするため、revision 0を
含むfileはcorruptである。truncated/parse不能、必須field欠落、V1 schema/範囲/step invariant違反、storageVersion欠落・非数値・
1未満は`setup_progress_corrupt`、safe integerのstorageVersion>1はread-only `setup_progress_future_version`とする。どちらも
I/O/catalog errorへ混ぜずexact raw bytesを保持し、自動上書きしない。

corrupt時はStart 0の専用routeで`未完了の言語設定を復元できませんでした。`、`最初から設定`、`終了`を表示する。
`reset_setup_progress(expectedRawSha256)`だけがcontroller lock内でcurrent raw SHAを照合し、同じdirectoryの一意な
quarantine fileへatomic renameしてdirectory fsyncする。成功後だけ`setup_progress_reset(..., progressRevision: 0)`を返してfresh
Step 1へ移り、失敗は`quarantine_failed`でraw/UI/focusを保持する。stale SHAはwrite/rename 0で
`stale_setup_progress_reset`を返す。
future時は`この未完了の言語設定は新しいバージョンで作成されています。アプリを更新してください。`と`アプリを更新` / `終了`
だけを表示し、reset actionを出さない。いずれも`終了`はrawを変更しない。

progress復元時は外側と内側draftのcatalog revision/hash完全一致をまず検証する。currentまたはaccepted predecessorの
exact immutable artifactだけで全IDを再検証し、その後current policy overlayを適用する。known revisionのhash不一致は
`catalog_integrity_error`、unknown/future revisionは`catalog_update_required`、現行policy denyは
`catalog_policy_blocked`へ分類する。raw progressを保持し、別言語/modeへのfallbackや旧binaryによる上書きを行わない。

T105生成catalog consumerはcurrent identityに加え、binaryが安全に移行できる有限集合を持つ。

```ts
interface LanguageCatalogIdentity {
  readonly currentRevision: string
  readonly currentManifestSha256: string
  readonly acceptedPredecessors: readonly {
    readonly catalogRevision: string
    readonly manifestSha256: string
  }[]
}
```

profileのrevision/hashがcurrentと完全一致なら通常loadする。predecessorの同じ組に完全一致したときだけcurrent graphで
再検証し、profile revision/hash・必要なnotice receipt・`snapshotRevision`を1 atomic writeでcurrentへ移行する。
どちらにも一致しない組は、日付・semver・文字列順からold/futureを推測せずread-only
`catalog_update_required`にする。revision一致/hash不一致も同じ安全側で扱い、古いbinaryはlanguage subtreeを上書きしない。
current manifestが列挙するaccepted predecessorは、engine packageにもimmutable JSON+sidecarを同梱し、baseline/historyの
exact ID検証だけに使う。identityだけを列挙してartifactを欠くbuildはreadiness failとし、current graphで旧IDを推測しない。

`LanguageProfileState`はsettings parserのload結果で、LanguageControllerはこれを§5.3のdiscriminated
`LanguageSnapshot.hydration`へそのまま写像する。needs_setupのreason/draftを落とす別DTOを作らない。

Invariant:

1. `schemaVersion===1`、status complete
2. enabledはcurrent listed catalog IDかつ、current editionでprimaryとの往復に少なくとも1つの実用的な
   mode/pathがavailableなものだけ。重複なし、catalog順、2件以上
3. primaryとdefaultMeetingはenabled内。primaryはcurrent editionで少なくとも1つの非self往復partnerを持ち、
   enabledの各非primaryは`hasAnyBidirectionalAvailable(primary,candidate, editionGraph)`を満たす。
   profile保存は特定mode/pathへ束縛せず、mode/path変更だけでrepairへ落とさない
4. primary≠defaultMeeting。初版は通訳profileだけを扱い、同一言語/文字起こし専用をT104で新設しない
5. `auto`、空文字、任意string、future versionをV1へ丸めない

### 5.3 DesiredとActive

```ts
export interface LanguagePair {
  readonly myLanguage: ProfileLanguageId
  readonly meetingLanguage: ProfileLanguageId
}

declare const runnableCapability: unique symbol
export interface CapabilityApplications {
  readonly local:
    | { readonly kind: 'not_required' }
    | { readonly kind: 'required'; readonly directionalCapabilityIds: readonly [string, string] }
  readonly cloud:
    | { readonly kind: 'not_required' }
    | {
        readonly kind: 'required'
        readonly path: 'direct' | 'relay'
        readonly directionalCapabilityIds: readonly [string, string]
      }
}

export interface RunnableCapabilitySelection {
  readonly catalog: CatalogSnapshotIdentity
  readonly pair: LanguagePair
  readonly mode: 'listen' | 'consecutive' | 'simultaneous'
  readonly displayPath: 'local' | 'direct' | 'relay'
  readonly applications: CapabilityApplications
  readonly [runnableCapability]: true
}

export interface EpochPair {
  readonly activeEpoch: number
  readonly catalog: CatalogSnapshotIdentity
  readonly pair: LanguagePair
  readonly mode: RunnableCapabilitySelection['mode']
  readonly displayPath: RunnableCapabilitySelection['displayPath']
  readonly applications: CapabilityApplications
}

interface ApplicationEpochBase {
  readonly activeEpoch: number
  readonly catalog: CatalogSnapshotIdentity
  readonly pair: LanguagePair
  readonly mode: RunnableCapabilitySelection['mode']
  readonly directionalCapabilityIds: readonly [string, string]
}

export interface CatalogSnapshotIdentity {
  readonly catalogRevision: string
  readonly catalogManifestSha256: string
}

export interface LocalAppliedEpoch extends ApplicationEpochBase {
  readonly application: 'local'
  readonly path: 'local'
}

export interface CloudApplicationEpoch extends ApplicationEpochBase {
  readonly application: 'cloud'
  readonly path: 'direct' | 'relay'
}

export type AppliedApplicationEpoch = LocalAppliedEpoch | CloudApplicationEpoch
export type CloudAttemptEpoch = CloudApplicationEpoch
export interface RelayCloudAttemptEpoch extends CloudApplicationEpoch {
  readonly path: 'relay'
}

// relay protocol境界では既存ListenOptions（meetingLangにautoを含む）を再利用しない。
// T105生成adapterがProductLanguageIdをversion付きwire codeへ変換してから送る。
export type ConcreteLanguagePair = LanguagePair
export interface RelayStartSessionInput {
  readonly cloudAttempt: RelayCloudAttemptEpoch
  // catalog_revisionはcloudAttempt.catalogから生成し、current profile/settingsから再合成しない。
  // meetingId/mode/idempotency等の既存fieldは不変
}

export interface LanguageRuntimeSnapshot {
  readonly preferredPair: LanguagePair | null
  readonly preferredMode: RunnableCapabilitySelection['mode'] | null
  readonly committed: EpochPair | null
  readonly pending: EpochPair | null
  readonly localApplied: LocalAppliedEpoch | null
  readonly cloudAttempt: CloudAttemptEpoch | null
  readonly cloudApplied: CloudApplicationEpoch | null
  readonly effectiveHeaderLanguages: readonly ProfileLanguageId[]
  readonly pinnedActiveLanguages: readonly KnownLanguageId[]
  readonly snapshotRevision: number
  readonly epochCounter: number
  readonly phase: 'stable' | 'starting' | 'switching' | 'degraded'
  readonly localApplication:
    | { kind: 'not_required' }
    | { kind: 'pending' }
    | { kind: 'applied' }
    | { kind: 'unavailable'; reason: string }
  readonly cloudPath: 'none' | 'direct' | 'relay'
  readonly cloudApplication:
    | { kind: 'not_required' }
    | { kind: 'pending' }
    | { kind: 'applied' }
    | { kind: 'degraded'; retryable: true; reason: string }
    | {
        kind: 'unavailable'
        retryable: false
        reason:
          | 'forbidden'
          | 'frozen'
          | 'nonretryable_4403'
          | 'catalog_stale'
          | 'unsupported_language_pair'
          | 'credential_missing'
          | 'credential_invalid'
          | 'provider_unavailable_nonretryable'
      }
  readonly pendingMessage: string | null
}

export type LanguageSnapshot = LanguageRuntimeSnapshot & (
  | { readonly hydration: 'loading' }
  | ({ readonly hydration: 'needs_setup' } & NeedsSetupPayload)
  | { readonly hydration: 'ready'; readonly profile: LanguageProfileV1 }
  | {
      readonly hydration: 'error'
      readonly issue:
        | { kind: 'future_version'; foundVersion: number }
        | { kind: 'catalog_update_required'; foundRevision: string; currentRevision: string }
        | { kind: 'read_error'; retryable: true }
        | { kind: 'catalog_integrity_error'; retryable: false }
        | {
            kind: 'setup_progress_corrupt'
            reason: 'malformed_json' | 'schema_invalid' | 'step_invariant' | 'invalid_storage_version'
            rawSha256: string
          }
        | { kind: 'setup_progress_future_version'; foundVersion: number }
    }
)

export interface PersistedLanguageSettingsV1 {
  readonly languageProfile: LanguageProfileV1
  readonly preferredPair: LanguagePair
  readonly preferredMode: RunnableCapabilitySelection['mode']
  readonly snapshotRevision: number
}

export interface ListenStartCommand {
  readonly expectedSnapshotRevision: number
}

export type LanguageCommand =
  | {
      kind: 'complete_setup'
      expectedSnapshotRevision: number
      profile: LanguageProfileV1
      preferredMode: RunnableCapabilitySelection['mode']
    }
  | {
      kind: 'save_profile'
      expectedSnapshotRevision: number
      profile: LanguageProfileV1
      preferredMode: RunnableCapabilitySelection['mode']
    }
  | {
      kind: 'change_active_capability'
      expectedSnapshotRevision: number
      pair: LanguagePair
      mode: RunnableCapabilitySelection['mode']
    }
  | { kind: 'meeting_started'; meetingId: string; committed: EpochPair }
  | { kind: 'meeting_ended'; meetingId: string }
```

`expectedSnapshotRevision`不一致はtyped `stale_snapshot`で最新snapshotを返す。UIはdraftを破棄せず差分を
表示して再確認する。`snapshotRevision`はprofile/preferred/UI CAS用で、受理した永続変更ごとに進める。
`activeEpoch`はmeeting開始とHeaderのactive pairまたはmode変更だけで採番し、PCM/client/session/T102/logへ使う。
会議中のprofile保存ではsnapshotRevisionだけが進み、activeEpoch/session/PCMは変えない。
`activeEpoch`はmeetingごとに1から単調増加し、識別子は`(meetingId, activeEpoch)`。meeting外へ永続化せず、
別meetingのepochと比較しない。`epochCounter`は当該meetingで割り当てた最大値で、failed/supersededを含め
一度割り当てた値を再利用しない。startのcandidate epochはstarting token内に置き、meeting publish時に1を確定する。
`committed/pending`は必ず`EpochPair`ごと、`localApplied/cloudAttempt/cloudApplied`は
`AppliedApplicationEpoch`ごと原子的に更新し、catalog identity/pair/mode/epoch/path/capability IDを別々に代入しない。

`change_active_capability`は既存processing mode ownerと同じmain transactionでmodeをcommitし、pairだけまたはmodeだけを
先にpublishしない。`protocol.ts`のrequest builderは`RelayStartSessionInput`だけを受け、HTTP DTOは
`cloudAttempt.catalog/pair/mode/path/directionalCapabilityIds`から作り、Commercial境界は`path=relay`以外を拒否し、
coordinatorは同じtupleのactiveEpochを保持する。
local providerは`applications.local`、cloud providerは`applications.cloud`のIDだけを使用し、片方の証跡を
もう片方へ流用しない。境界runtime validatorも
`meetingLanguage === 'auto'`、unknown、same pairを拒否する。profile controllerを経由しないdebug/旧呼出しでも
POST前に止め、`auto`を送らない。T105 green後は`catalog_revision`を必ず送る。T104単独のmock adapterでは
fixture revisionを保持するがproduction HTTPを先行変更しない。

`preferredPair/preferredMode`はidle/headerの次回値、`committed`は最後に全required applicationで安定した値、
`pending`は現在の切替targetである。`localApplied`/`cloudAttempt`/`cloudApplied`はapplicationごとの事実を表し、
degraded中に同じと仮装しない。
`cloudPath`はeditionではなく実効経路で、editionを問わずlocal-only=`none`、Personal cloud=`direct`、
Commercial cloud=`relay`。一時的なretryable/terminal縮退でも選択modeがcloudならpathはdirect/relayのままにし、
`cloudApplication`で事実を表す。利用者がprocessingModeをlocalへ変えた時だけnoneへ移し、relay session/T102 timerを停止する。
`catalog_stale|unsupported_language_pair`はCommercialの非retry terminalで、T102 timer/resume tokenを破棄し、
local処理とcapture/AudioJournalを継続、simulはidleにする。利用者がappを更新またはavailable pairを選び直すまで
同じcatalog/pairの自動retryを起こさない。
設定のprofile変更はpreferredを整合化するがmeeting中の各applied selectionは変えない。Header変更だけがactive commandを送る。
cloud POSTを許可する唯一の正はcontroller lock下の`cloudAttempt`である。required local publish後、または
local not_requiredのphrase/capture境界後に、pendingのcloud applicationから原子的に作る。初回POST応答前、WS ready前、
quota/connection retry中も同じattemptを保持し、terminal/meeting end/local modeへの変更で消す。newer pendingはその
authorization barrierを越えるまでold attemptを置換しない。`cloudAttempt=null`ならT102を含むsession producerはPOST 0件。
rapid変更でcommitted=A/e1、cloudAttempt=B/e2、pending=C/e3ならCがbarrier前はB/e2、barrier後はC/e3を使い、
pair/mode/epochを別stateから合成しない。local prepare中の未適用pendingをPOSTしない。

`LISTEN_START`はrendererからpair/modeを受け取らない。`expectedSnapshotRevision`だけを受け、mainが
controller lock内で最新`preferredPair+preferredMode`を同時snapshotし、effective processing pathから
`RunnableCapabilitySelection`を発行する。そのselection/activeEpochでcandidate EpochPairと内部`meeting_started`を
生成する。debug/E2E/古いwindowも同じgateを通し、
raw pairを渡す別経路を作らない。

## 6. Main settingsとmigration

### 6.1 Raw parse

`loadSettings()`は`JSON.parse as Partial<UserSettings>`のspreadをやめ、少なくとも言語関連fieldをpure parserで
検証する。他設定のmigrationを壊さない。profile parserはresult unionを返し、throw/renderer fallbackを正にしない。

future `schemaVersion>1`はread-only error。古いbinaryがV1 defaultsをmergeして保存してはならない。
永続化の唯一正は`PersistedLanguageSettingsV1`であり、profile、idle/次回用pair、preferred mode、snapshotRevisionを
1回のwriteで更新する。旧root `myLang/meetingLang`はmigration入力としてだけ読み、V1 commit成功後は削除し、
二重正本としてmirrorしない。`snapshotRevision`は保存するたびに「現在値+1」を同じatomic writeへ含める。
起動時は保存値を正とし、欠落時だけ0からmigrationする。write成功前にrendererへ新snapshotRevisionを返さない。
crash後も最後に成功した値へ戻り、session logのactiveEpochと合成しない。

future language subtreeがある間も、PTT key等の無関係設定は保存してよい。ただしsettings writerはraw
language subtreeをbyte-equivalentに退避・復元し、parse/merge/default適用を一切行わない。これを保証できない
writer経路では全settings writeをtyped `future_language_settings_read_only`で拒否する。

`preferredPair`は両値がcatalog内、enabled内、別値で、`preferredMode`はclosed enumであり、起動時の実効processing pathに
対する`RunnableCapabilitySelection`を発行できなければならない。mode欠落、unknown mode、現在pathでunavailableは
pairとmodeを保持した再確認draftにし、別modeへ黙ってfallbackしない。
`snapshotRevision`は非負safe integer。
valid profileにpair欠落/不正が併存する場合はprofileの`primary/defaultMeeting`から再確認draftを作り、
`invalid_profile`として保存前確認を要求する。snapshotRevision欠落はmigration時だけ0、不正/負/非safe integerは
invalidとして再確認し、黙って0へ丸めない。
保存は一時ファイル→fsync可能な範囲→renameのatomic replaceを推奨するが、既存settings writer全体へ広げる場合は
別の既存テストを壊さないこと。最低条件はprofile/pair/mode/revisionを1回のwriteで保存し、途中状態を作らないことである。

### 6.2 Migration matrix

| Raw input | Draft | setup reason | 自動開始 |
|---|---|---|---|
| settings fileなし | OS localeがcatalog内ならprimaryを事前選択。jaならavailable ja/en/zh-Hans/koをおすすめcheck済み。未対応ならprimary未選択 | fresh_install | 不可 |
| profileなし + concrete `myLang/meetingLang` | primary=my、旧3言語だけをja/en/zh-Hansへ移行、defaultMeeting=meeting。koは自動追加しない | legacy_pair | 確認まで不可 |
| profileなし + `myLang`だけ | 読めるmyだけprimary候補、defaultMeetingは未選択 | legacy_auto_requires_target | 不可 |
| profileなし + 両field欠落 | primary/defaultとも未選択 | fresh_install | 不可 |
| profileなし + concrete same pair | primary=my、読める旧候補だけを保持、defaultMeetingは未選択 | legacy_auto_requires_target | 不可 |
| profileなし + `meetingLang=auto` | primary=my、読める旧候補だけを保持、defaultMeeting未確定 | legacy_auto_requires_target | 不可 |
| valid V1 + current revision/hash完全一致 | そのままcanonicalize（意味変更なし） | — | 可 |
| valid V1 + accepted predecessor revision/hash完全一致、全IDとwhole-profile invariantがcurrentでも有効 | currentで再検証しrevision/hashをatomic更新、変更通知receiptも同write | — | write成功後可 |
| valid V1 + preferredPair欠落/不正 | profileのprimary/defaultをdraftへ保持 | invalid_profile | 不可 |
| valid V1 + preferredMode欠落 | pairを保持しStep 3でmodeを再確認 | legacy_pair | 確認まで不可 |
| valid V1 + preferredMode unknown / current processing pathでunavailable | pair/modeをdraftに保持し、available modeを明示選択させる。暗黙fallbackなし | invalid_profile | 不可 |
| valid V1 + snapshotRevision欠落 | migration時だけ0を付与し1回確認 | legacy_pair | 確認まで不可 |
| valid V1 + snapshotRevision不正 | profileをdraftへ保持しrevisionは確定しない | invalid_profile | 不可 |
| malformed/unknown ID/empty/duplicate | 読めるprimary候補だけ保持、確定値は作らない | invalid_profile | 不可 |
| packaged manifest schema/hash不正 | wizard draftを作らず再導入案内 | error: catalog_integrity_error | 不可 |
| 新manifestでprimary/defaultがsuspended | Known tombstoneで現値を説明し再選択。自動fallbackなし | catalog_policy_blocked | 不可 |
| future-like/任意unknown revision、またはrevision/hash不一致 | 文字列比較せずdraftを作らず更新案内 | error: catalog_update_required(found,current) | 不可・全言語write禁止 |
| V1 primaryが新catalogから消滅 | remaining候補を表示するが未選択 | primary_removed_from_catalog | 不可 |
| V1 defaultMeetingが新catalogから消滅 | primary/remaining enabledを保持、defaultMeeting未選択 | invalid_profile | 不可 |
| V1の非primary・非defaultだけ消滅 | 当該IDを除外し1回通知、pair不変 | — | 可 |
| version>1 | draftを作らずupgrade案内 | future_version | 不可・上書き禁止 |

OS localeはBCP 47をcanonicalizeし、`ja-* → ja`、`en-* → en`、`ko-* → ko`、
`zh-CN/zh-SG/zh-Hans → zh-Hans`
だけを事前選択する。`zh-TW/zh-HK/zh-MO/zh-Hant`は初版catalogの`zh-Hans`へ黙って丸めず、
未選択とする。catalog IDの削除/意味変更はschema version更新と明示migrationなしに行わない。

旧autoの説明copy:

> 以前の「自動判定」は、自分の発話の通訳先を英語として扱っていました。誤った言語へ音声を送らないため、
> 今後使う相手の言語を選んでください。

既存利用者にも確認を要求する理由は、暗黙の英語送出を安全な値へ変えるためである。確認前の既存settingsを
黙って書き換えない。

### 6.3 Hydrate/start race

Appの初期`meetingLang='auto' / myLang='ja'`を操作可能なstateとして使わない。初期snapshotはloading。
rendererはloading/needs_setup/errorでStartをdisabled、mainのLISTEN_STARTもprofile ready、pair invariant、
expected snapshot revisionをcontroller lock内で確認する。stale snapshotはmeeting/sessionを0件のまま最新snapshotを返す。
renderer gateだけではE2E/debug/古いwindowから迂回できるため不十分。

hydrateの表示とtimeoutは次で固定する。

- `hydration='loading'`では専用in-window `language-setup` routeだけを描画し、cockpitの会議操作はDOM/
  accessibility treeへ載せず、背景`inert`、`dialog`、`aria-modal`、backdropを0にする。routeの見出し
  `言語設定を読み込んでいます。`とdeterminateでないprogressを表示する。領域は`aria-busy=true`、
  見出しを参照する`role=status aria-live=polite`とし、同じhydrate attempt中は再描画/timer tickごとに
  読み上げない。仮profile、仮pair、空の57言語一覧をreadyとして表示しない。
- mainがcatalog、settings、migrationをまとめて開始してからmonotonic 10秒で完了しなければ、その
  `hydrateGeneration`を失効させて`hydration='error' / read_error`へ遷移する。可能なI/Oはabortし、
  timeout後のlate resultは保存、ready push、Start許可へ使わない。
- error viewは既存copy `言語設定を読み込めませんでした。もう一度お試しください。`、primary action
  `再試行`を表示し、error見出しへfocusする。`RETRY_LANGUAGE_HYDRATE`はsingle-flightで新しい
  `hydrateGeneration`と10秒deadlineを1本だけ開始する。連打、古いwindow、前generationのlate resultは無視する。
  retry開始時だけloading statusを1回読み、成功時はneeds_setupの見出しまたはcockpit main headingへfocusする。
- retryは`failedHydrateGeneration`がmainのcurrent error generationと一致した場合だけ受理し、controller lock内で次の
  generationを1回採番して`hydrate_retry_started`を返す。不一致はI/O 0で`stale_hydrate_generation`を返す。hydrateの
  snapshot/push/resultは必ずgenerationを持ち、main/rendererともcurrent以外を保存、ready遷移、focus移動、Start許可へ
  使わない。連打では最初の受理だけが新規I/Oを作り、後続はcurrent generationを返す。
- offline、読込例外、catalog integrity/future schemaは既存の別issue/copyへ分類し、timeoutをintegrity errorや
  空profileへ変換しない。アプリ再起動は未完了generationを復元せず、disk上の正本からgeneration 1を開始する。

## 7. Controller状態遷移

| 現在 | command/event | 次 | 不変条件 |
|---|---|---|---|
| loading | SETTINGS_READY(profile) | ready/idle | preferred=profile default pair+saved mode |
| loading | NEEDS_SETUP | needs_setup | Start不可 |
| needs_setup | COMPLETE_SETUP valid + save OK | ready/idle | 成功応答後だけsetup routeを終了してcockpitへ遷移 |
| needs_setup | invalid/save fail | needs_setup | draft保持、error focus |
| idle | SAVE_PROFILE(profile+preferredMode) | idle | preferred pairはprofile primary/defaultから導出。profile+pair+mode+revisionを1 write、header options更新 |
| idle | CHANGE_ACTIVE_CAPABILITY(pair+mode) | idle | activeなし、exact pathをmainが導出・検証してpreferred更新 |
| idle | LISTEN_START(current snapshotRevision) | starting token/eN | mainがlatest preferredをsnapshot。staleなら開始0件 |
| starting | required local applied + cloud not_required | listening stable eN | await後にtoken/snapshotRevision再検証、selection commit、meeting最大1件publish |
| starting | required local applied + cloud required | listening cloud-pending eN | meeting最大1件publish後、pending cloud planからcloudAttempt=eNを確定してsession開始 |
| starting | local not_required + cloud required | listening cloud-pending eN | capture/AudioJournal境界後、cloudAttempt=eNを確定してsession開始。存在しないlocal prepare 0 |
| starting | LOCAL_FAILED/throw/timeout token current | ready/idle | meeting/cloud session 0、prepared resource close、token/candidate epoch失効、typed start failure、renderer success 0 |
| listening cloud-pending | CLOUD_READY current | listening stable eN | required local appliedまたはlocal not_requiredとcloud currentのjoin成立でcommit |
| listening cloud-pending | cloud retryable/terminal fail | degraded retrying/terminal | local appliedならlocal継続。local not_requiredならcapture/AudioJournalだけ継続し翻訳/通訳idle。terminalはtimer停止 |
| starting | SAVE/CHANGE/STOP/quit | starting cancelled | token失効、prepared resource close、meeting/session 0件。後続commandを直列実行 |
| listening | SAVE_PROFILE(profile+preferredMode) non-active edit | listening same eN | 次回preferred pair/modeとsnapshotRevisionだけ更新。activeEpoch/session/PCM/backfill不変 |
| listening | SAVE_PROFILE removes active | listening same eN | 次回preferred pair/modeとsnapshotRevisionだけ更新。runtimeをpin |
| listening | CHANGE_ACTIVE_CAPABILITY(pair+mode) | switching eN+1 | local/cloud別exact planをmainが導出・検証し、`pending={pair,mode,displayPath,applications,activeEpoch:++epochCounter}`を原子的に作る |
| switching | required local applied + cloud not_required | listening applied | localApplied=pending後、committed=pendingをtupleごとcommit |
| switching | required local applied + cloud required | switching/degraded | localApplied後にpendingからcloudAttemptを原子的に置換しnew cloud session開始。cloud成功を捏造しない |
| switching | local not_required + cloud required | switching/degraded | phrase境界後にpendingからcloudAttemptを原子的に置換しsession開始。localApplied待ちを捏造しない |
| switching | LOCAL_FAILED current | listening previous | new cloud POST 0。new localをpublishせずold localを維持しfailureを1回通知 |
| switching/degraded | CLOUD_READY current + required local applied | listening applied | required local/cloudが同じpending tupleの時だけcommitted=pending |
| switching/degraded | CLOUD_READY current + local not_required | listening applied | cloud currentだけでrequired join成立、committed=pending |
| switching/degraded | CLOUD_READY without required local current | switching/degraded | cloud factだけ保持しcommit不可。localRequired時はこの順序をproducerで禁止 |
| switching | stale ready/callback | switching | 無視+metric |
| switching | newer CHANGE | switching newest | 中間start/readyをcommitしない |
| switching | cloud retryable fail | degraded | local appliedならlocal継続、not_requiredなら翻訳/通訳idle。controlled-live resume token破棄 |
| switching/degraded | CLOUD_TERMINAL current | degraded terminal | retry/timer/token失効、required localだけ維持、simul idle、後続ready/credit無視 |
| degraded terminal direct | CLOUD_CONFIG_CHANGED | switching cloud-pending | credentialをmainで再検証後だけ明示的に再評価。自動timer retryではない |
| any meeting | MEETING_ENDED | idle | retry/timer/activeEpoch/cloudAttempt失効、desiredへ収束 |
| quota degraded | CREDITED/RETRY | existing T102 | controller lock下のcloudAttemptだけを再利用。nullならPOST 0。simul idle |

`RunnableCapabilitySelection.applications`はlocal/cloudを別々に検証した正本である。local+cloudでは両方の
directional capability IDsを保持し、local-only/cloud-onlyでは不要側を`not_required`にする。片側のID欠落・stale・
別provider snapshot混入時はselectionを発行しない。badgeの`displayPath`は表示contextでありapplication証跡の代用にしない。

application planでlocal requiredの場合、localの切替はprepare/publishの2段階とする。new activeEpochのsession/providerを準備しreadyを確認するまで
旧local pointer/sessionを閉じず、prepare失敗時は旧pairが実際に動いていることを確認してから「{old}のまま」と通知する。
localがnot_requiredならこのbarrier自体を作らない。cloudは`cloudPath=none`なら`not_required`、direct/relayなら
required local publish後、またはlocal not_requiredのphrase/capture境界後にnew sessionを作り、
current generationのreadyで`applied`とする。万一new cloudを先に作った後にlocalが失敗した経路ではnew cloudを
即時closeし、旧cloud pairをcurrent epochの回復規則で再確立するまでstableを名乗らない。

LISTEN_START全体はLanguageControllerの単一直列operationとする。`starting{token, expectedSnapshotRevision,
meetingId, candidate: EpochPair}`をmain内だけに保持し、async local prepareの各await後にtokenとsnapshotRevisionを再検証する。
同時Startは同じtokenへjoinしてmeeting最大1件。SAVE/CHANGE/STOP/quitはstartingを失効させ、prepared local/cloudを
closeしてから受信順に実行する。失効tokenはmeeting、session、renderer successをpublishしない。

same pairはprofile、Header command、session producerのすべてでtyped validation errorとする。文字起こし専用は
provider生成/課金契約がないT104で見せかけ実装しない。

## 8. Phase/utterance/PCM境界

### 8.1 逐次

- idle: 直ちに切替開始
- recording: 現在の発話を旧pairで確定・翻訳・送出まで完走し、その後切替
- translating: in-flight旧targetを完走し、その後切替
- speaking: queued旧targetを排水し、その後切替
- barge-in/cancel: 既存delivery契約で決着後、次発話から新pair

1発話の原文、訳、TTS、送達記録は同じactiveEpochを持つ。途中でtargetを書き換えない。

### 8.2 Live

command後、新しいsource audioを旧targetの新phraseへ投入しない。旧phraseは**最初の音声byteがplayback
queueへ受理された時点**でcommit済みとし、playback drain完了まで旧pairで完走する。1 byteもqueueへ
受理されていない旧target audio/responseはcancelする。drain完了をphrase境界としてold sessionを閉じ、
new pair/activeEpochのsessionを作る。current ready後だけ次phraseのAI音声を再開する。切替中にraw voiceへ戻さない。

自動再開は、availability低下を一度も伴わずに完了したcontrolled language swapが持つ
一時的`resumeLiveToken(activeEpoch)`でだけ許可する。quota/connection/terminal/degraded/
`onCloudLaneStopped`のいずれかを受けた瞬間にtokenを破棄しsimulをidleへ落とす。その後のreadyは
Listen/逐次だけを復帰させ、S39-4/T102どおりsimulを自動再開しない。

### 8.3 PCM epoch

relayへ渡すpending itemを最低限次へ変える。

```ts
type PendingAudio = {
  activeEpoch: number
  lane: 'remote' | 'my'
  pcm: Buffer
}
```

profileに保存するIDはunbranded Product IDである。`validateProfile`はany practical mode/pathの往復を検査する。
一方、会議開始・Header Apply・mode変更は`validateRunnableCapability({pair,mode,processingRoute}, graph)`がlocal/cloud
applicationごとのexactな両方向rowを確認した場合だけ`RunnableCapabilitySelection`を発行する。primary自身をself edgeで検証せず、専用の
non-orphan predicateを使う。processing mode/pathが変わってもprofileは保持し、実行可能性だけを再評価する。

`EpochPair`は互換名を維持するが、pairだけでなくmode/displayPathとlocal/cloud別capability IDsを持つ不可分な実行epochである。
`buildApplicationPlan(selection)`はmanifest rowと実効processing routeから、各applicationのrequired/not_requiredを導出する。
cloud-only言語では`localApplication=not_required`を正規状態とし、存在しないlocal rowを準備しない。

new clientへflushできるのはclientのactiveEpochと一致するitemだけ。旧epoch itemはnew pairへ送らない。
old clientで排水済みなら完了。排水不能でもAudioJournalとlocal STTへは残し、cloud由来の欠落だけ
engine-localの`language_switch_cloud_gap`としてsession log/metricへ1回記録し、既存gap表示componentへ写像する。
serverが生成するwire `translation_gap(reason=watermark_recovery_unavailable)`をclient側で捏造せず、producer、
metric、test fixtureを分離する。「交換中の音声を保留してready後に送る」S39-5は
**new activeEpochの音声**に限定して解釈し、旧pair音声を新pairとして解析しない。

local gapのdedupe keyは`(meetingId, fromActiveEpoch, toActiveEpoch, lane)`。old pending PCMが実在し、
old sessionでdrain不能と確定したときだけ1件生成し、PCM chunk、timer、retry、UI再mountごとに増やさない。

T102のquota retryはcontrollerからcurrent `cloudAttempt`を使用時取得する。timer作成時のpairをclosureへ固定しない。
initial cloud-onlyのPOST後ready前もattemptを保持し、old selectionからcloud-onlyへswitchした場合もauthorization barrier後は
new attemptを再試行する。local prepare中はnew selectionをPOSTせず、stale epoch ready、meeting終了後ready、
terminal reason後retryは全て無視する。

### 8.4 言語履歴eventとfold

`meeting.json`の開始pairは互換のため残し、v2 meeting publishでは次のadditive baselineを同じdurable writeへ保存する。

```ts
interface InitialCapabilitySelectionV2 {
  readonly eventVersion: 2
  readonly initialSelection: EpochPair // activeEpoch=1、pair/mode/displayPath/local・cloud IDsを完全保持
}
```

baseline write成功をmeeting publish/renderer success/初回cloud POSTより前のbarrierにし、失敗時はmeeting/session 0、
prepared resource closeとする。切替前にcrashしてもbaselineがepoch 1と初区間selectionの正であり、現在settings/preferredから
再構成しない。再起動時はrequired applicationをpending/not_requiredへ戻して同じe1 selectionを再prepareし、e1を別selectionへ
再利用しない。baseline decoderはfield自体の欠落だけをlegacyとみなす。fieldが存在する場合は`eventVersion===2`、
完全な`initialSelection`、`activeEpoch===1`、pair/mode/pathとlocal・cloud directional capability IDのmanifest整合を全て要求する。
partial/不整合はraw保持+`corrupt_baseline`、未知versionはraw保持+`unsupported_baseline_version`とし、selection適用、
現在settings/preferredからのfallback、meeting resume、session作成を全て0にする。開始pairによる履歴のpair-only表示だけは許す。
`initialSelection.catalog={catalogRevision,catalogManifestSha256}`はselection作成時のimmutable catalogをpinする。currentまたは
同梱されたaccepted predecessorのrevision+hash完全一致artifactだけでapplication IDを検証し、current catalogから再解決しない。
accepted predecessorで検証できてもcurrent policyがlanguage/capabilityをsuspended/retired/security denyにした場合は
`catalog_policy_blocked`としてresume/session 0、unknown/非同梱identityは`catalog_update_required`としてresume/session 0、
known revisionのhash不一致は`corrupt_baseline`とする。いずれも履歴rawと録音・議事録の閲覧は保持する。
切替は次のappend-only meta eventで記録する。

```ts
type LanguagePairChangedMeta = {
  kind: 'meta'
  at: number // meeting開始からのmonotonic milliseconds。wall clockではない
  meta: {
    event: 'language_pair_changed'
    eventVersion: 2
    activeEpoch: number
    stage: 'requested' | 'local_applied' | 'cloud_applied' | 'degraded' | 'superseded' | 'failed'
    from: LanguagePair // v1 reader互換表示用。mode-onlyでは同値
    to: LanguagePair   // v1 reader互換表示用。mode-onlyでは同値
    fromSelection: Omit<EpochPair, 'activeEpoch'>
    toSelection: Omit<EpochPair, 'activeEpoch'>
    cloudPath: 'none' | 'direct' | 'relay'
    reason?: 'local_prepare_failed' | 'cloud_retrying' | 'cloud_terminal' | 'newer_epoch'
  }
}
```

event名は旧reader互換のため維持するが、v2ではpair-onlyでなくcapability selection変更を意味し、fold/exportの正は
`fromSelection/toSelection`である。mode-onlyは`from===to`でもmode/application IDsが変わるため必ず記録する。
`requested`はcandidate epochを予約して`epochCounter`を進めるが、committed/local/cloud tupleを進めない。
current activeEpochの`local_applied`がlocalの新epoch境界、
`cloud_applied`がcloud laneの新epoch境界である。`degraded`はlocal/cloud差を付記し、`failed`は
旧epoch維持、`superseded`は対象activeEpochの未確定intentを閉じる。foldはactiveEpoch内のstageを上記の順で解釈し、
crashで`requested`だけが残っても実動selectionを変えない。`eventVersion`欠落はv1 pair-onlyとして読み、
mode/applicationの事実を捏造しない。`eventVersion=2`でselection field欠損はcorruptとしてselection適用0、
未知future versionはraw保持+unsupportedとしてselection適用0。旧logにeventがない場合は`meeting.json`の開始pairを
全区間へ使う。旧readerが未知fieldを無視できるshapeを維持し、既存metaへ浅いmergeしない。

同一meetingをcrash recoveryする場合は全stage（requested/failed/supersededを含む）の最大activeEpochを
baselineの1とfoldして`epochCounter`へ入れ、次の割当は`max+1`とする。requested-only epochを再利用しない。
legacy baseline欠落logは開始pairをimplicit e1としてcounterだけ予約し、mode/application IDsを捏造しない。v2 eventがあるのに
baseline欠落ならcorruptとしてselection適用0。新しいmeetingIdは
別namespaceとして1から開始する。

## 9. UI詳細と固定copy

### 9.1 Wizard

root J-00とUI設計§13.3のcopyをそのまま使う。追加のvalidation copy:

- primary未選択: `自分が主に話す言語を選んでください。`
- 相手候補なし: `通訳を使うには、自分の言語とは別の言語を1つ以上選んでください。`
- default相手未選択: `通常の相手の言語を選んでください。`
- invalid: `言語設定に問題が見つかりました。内容を確認して、もう一度保存してください。`
- future schema/catalog: `この言語設定は新しいバージョンで作成されています。アプリを更新してください。`
- read error: `言語設定を読み込めませんでした。もう一度お試しください。`
- save error: `言語設定を保存できませんでした。入力内容は保持されています。もう一度お試しください。`
- transient read error: `利用できる言語を読み込めませんでした。会議は開始していません。もう一度お試しください。`
- integrity error: `言語データを確認できません。アプリを再インストールまたは更新してください。会議は開始していません。`
- policy blocked: `{language}は現在利用できません。別の言語を選んでください。`
- cloud catalog stale: `利用できる言語が更新されました。アプリを更新してください。録音と議事録は続いています。`
- unsupported pair: `この言語の組み合わせは現在利用できません。別の言語ペアを選んでください。録音と議事録は続いています。`
- corrupt meeting baseline: `この会議は安全に再開できません。録音と議事録は履歴から確認できます。新しい会議を開始してください。`
- future meeting baseline: `この会議は新しいバージョンのアプリで作成されています。アプリを更新してください。録音と議事録は履歴から確認できます。`
- catalog policy blocked on resume: `この会議で使用していた言語は現在利用できません。録音と議事録は履歴から確認できます。新しい会議を開始してください。`

schema/catalog update stateと`catalog_stale`には`更新を確認`buttonを置き、mainのedition-neutral update checkerを
1回起動する。更新機構を利用できない場合はallowlist済み公式download pageをmainから開き、renderer任意URLを
受けない。`unsupported_language_pair`はHeaderの`相手の言語`/`自分の言語`selectをprimary actionとする。meeting baseline recovery failureは
cockpitを再開状態に見せず、履歴上部のpersistent recovery panelに出す。corrupt/policy blockedは`履歴を開く`と
`新しい会議を開始`、future/catalog update requiredはそれらに`更新を確認`を加える。panel出現時は`tabIndex=-1`の見出しへ
focusし、本文を`role=status aria-live=polite`で1回だけ通知する。raw reason/version/hash/capability IDは画面へ出さない。
keyboardだけで全actionへ到達でき、action後は遷移先見出しへfocusする。各status/copyは遷移時に1回だけannounceする。

初回設定は同じBrowserWindow内の専用in-window `language-setup` routeであり、backdropを持たない。
`dialog`/`aria-modal`/背景inert/focus trapを使わず、window close/`Command+W`は現在Step/draftのflush ACK後に終了し、
失敗時はwindowを維持する。`Command+Q`は8秒以内にflushを再試行して失敗/timeoutでも終了し、保存成功を表示しない。
profile complete/Start許可は0のまま、次回は直近の保存成功checkpointから再開する。OS permission dialogやloginを
同時に出さない。stepを戻ってもprimaryごとのdraftを保持する。
primary変更で非互換になる言語は確認summaryへ列挙し、defaultMeetingを未選択へ戻す。暗黙fallbackせず、summaryへ
focusを移して利用者が相手言語を選び直すまで保存しない。

Step 2は57 targetを扱うため常に検索を表示する。check済み→おすすめ→地域filter→検索→全件の順とし、各sectionで
同じ言語を重複表示しない。検索はNFKC/case fold済みlabel/endonym/owner aliasへ一致し、0件は
`一致する言語がありません。検索条件を変えてください。`、隣接buttonは`検索をクリア`。結果件数は変更時に1回だけ読む。
各rowはcheckboxと`ローカル/クラウド × 字幕/逐次/同時`能力matrixをaccessible textで示す。各cellの往復tupleが
すべて`business_verified`なら`✓ ビジネス品質確認済み`、基本gateだけなら`利用可能`、rowなしなら`利用不可`と表示する。
compact summaryを置く場合も`✓ ビジネス品質確認済み: 逐次・クラウド`のようにscopeを本文へ含める。
提供tupleのないlisted languageはcheck不可で、disabled checkboxをおすすめへ混ぜず検索結果の説明領域へ分離する。

能力matrixはshared `CapabilityMatrix`のsemantic `<table>`に固定する。`caption`は
`{日本語名}と{primary日本語名}の利用可能な処理`、列見出しは`字幕 / 逐次 / 同時`、行見出しは
`ローカル / クラウド`で、それぞれ`th scope="col"` / `th scope="row"`を使う。各`td`の可視textは
上記3状態のいずれかとし、accessible nameから必ずpath、mode、状態（例:
`クラウド・逐次・利用可能`）を一意に取得できるようにする。status cell自体は非interactive・非tab stopとする。
言語rowのcheckboxは日本語名/endonymをaccessible nameに含め、当該言語のcompact capability summaryを
`aria-describedby`で参照する。詳細表示はcheckboxやtable cellへclickを兼用せず、独立した
`button aria-expanded aria-controls`とする。

### 9.2 Settings

見出し`言語`、説明`字幕・議事録・通訳で使う言語を管理します。`。Wizard fieldsを再利用する。
active unchecked時:

> 現在の会議で使用中です。別の言語へ切り替えるか、会議が終わると一覧から外れます。

primary変更をmeeting中に保存:

> 基本言語を変更しました。現在の会議は{old}のまま続き、次の会議から{new}を使います。

### 9.3 Header

HeaderBarはmain snapshotから導出した`availableLanguages`、`availableCapabilities`、`currentPair`、`currentMode`、
`pendingPair`、`pendingMode`、`phase`をpropsで受ける。
`MEETING_LANGS`/`MY_LANGS`を削除する。Headerには常時、DOM/読上げ順を
`相手の言語`select→`自分の言語`selectとして明示ラベル付きで表示する。pair/modeを連結したopener、mode control、
popover、Apply/Cancelは置かない。1つのselect変更を1操作とし、変更後pairと変更前のcurrent modeを不可分な1回の
`change_active_capability` commandで送る。rendererはpairだけ先行確定せず、exact effective pathの検証とcommitはmainが行う。

両selectはenabled+active pinの全候補をcatalog順で列挙し、もう一方の現在値と同じoptionを`disabled`にするため、
same-language pairは選択もcommand送信もできない。command in-flightまたはmain snapshotに`pendingPair`がある間は、
両selectへpending pairを表示してdisabledにする。成功後はcommitted pairへ収束する。CAS/runtime失敗時はcurrent pairへrollbackし、
inline `role=alert`で「元の言語設定に戻しました。もう一度お試しください。」と通知してselectを再び有効にする。
removed pinned言語はactive/pendingのどちらから明示的に離れたstableへcommitした時点でpinを外す。

- switching: `{target}に切り替えています。録音と議事録は続いています。`
- applied: `{target}に切り替えました。次の発話から反映します。`
- failed: `切り替えられませんでした。{old}のままです。録音と議事録は続いています。`
- degraded with local applied: `{target}はローカル処理へ反映済みです。クラウドへ再接続しています。`
- degraded cloud-only: `クラウドへ再接続しています。録音と議事録は続いています。翻訳と通訳は一時停止しています。`
- cloud terminal with local applied: `{target}はローカル処理へ反映済みです。クラウド処理は利用できません。録音と議事録は続いています。`
- cloud terminal cloud-only: `クラウド処理は利用できません。録音と議事録は続いています。翻訳と通訳は停止しています。`

switching/degraded/cloud terminal/success/failureはphase transitionごとに`role=status`/`aria-live=polite`で各1回。
毎frame/同phaseのretryで読み上げない。

### 9.4 A11y

- 初回設定は専用in-window routeの`main` landmark、route見出し、screen-reader用step名を持ち、
  `dialog`/`aria-modal`/背景inert/focus trap/backdropは0。route表示時は見出し`tabIndex=-1`へ初期focus
- window close/`Command+W`はflush ACK後に終了し失敗時はwindow維持。`Command+Q`は最大8秒で終了し、
  保存成功表示0、失敗時は次回直近checkpointから再開。profile complete/Start許可0
- native fieldset/legend/radio/checkbox/select/button
- error summaryへfocus、対象controlをaria-describedby、保存statusはrole=status
- endonymへcanonical BCP 47 `lang`（初回はja/en/zh-Hans/ko）、accessible nameは日本語名も含む
- keyboard-only、VoiceOver順、200% zoomで縦scroll可能、CTA stickyでも本文を隠さない
- 400% text spacingでもlabel/control/statusが重ならず、capability editorを完了できる
- 320 CSS px幅（1280 CSS px viewportの400% zoom相当）で本文を1 columnへreflowし、意味上必要な
  matrix内部scrollを除いてsetup route/pageに二方向scrollを作らない。matrixは列/行見出しとcellを欠落させず、
  必要時はmatrix自身の単一横scroll領域にし、keyboard focus時に対象cellを可視範囲へ入れる
- 全keyboard targetへsystem light/dark双方で固定したダークthemeの明瞭な`:focus-visible`を出し、sticky header/footer、scroll container、
  overlayでfocus indicatorまたはcontrolを隠さない。既存の`outline:none`だけでfocusを消さない
- pointer targetは原則macOS標準の28×28 CSS px以上、最低でもWCAG 2.2 AAの24×24 CSS pxまたは同等の
  target spacingを満たす。inline link等の例外を使う場合は対象と根拠をtest fixtureへ明記する
- `prefers-reduced-motion`でstep/overlay animationを無効化
- flag/色/コードだけに依存しない

## 10. Personal/Commercial parity

本機能はedition-neutralで、`@edition` importをcatalog、profile、wizard、settings language section、Headerへ
入れない。profileはlocal settingsだけに保存し、Commercial API/IPCを呼ばない。Commercial session開始は
T105生成adapterで具体的`meeting_language/my_language`と`catalog_revision`だけを送る。T104単独では新HTTP field/enumを追加しない。

同じnormalized fixtureで両buildのWizard全step、Settings language節、Header options/statusのDOM、
accessibility tree、screenshotを比較する。edition marker以外の差を許さない。言語copyはshared module以外へ
複製しない。

## 11. TDD順序

各phaseで先にtestを書き、対象testがredであることを確認してから実装する。red理由が期待した未実装ではなく、
既存test/環境破損なら進めない。

### Phase A: catalog/profile/migration pure

`tests/languageProfile.test.ts`:

1. 57 listed metadata fixtureの安定順、ID/label重複なし。公式57外research candidateは一般UI 0件、suspendedはtombstoneだけ
2. valid interpretation profile
3. empty、duplicate、unknown、tupleなし、suspended新規選択、片方向/表示mode tuple不足、auto、primary外、default外、same pairの不正
4. canonical order
5. fresh OS ja/en/ko/zh-CN/zh-Hans draft、jaは4言語おすすめcheck済み、zh-TW/zh-Hant/unsupported未選択
6. legacy concrete pair、myだけ、両field欠落、same pair、legacy auto、preferredMode欠落/unknown/path unavailable、invalid/corrupt、future version
7. future versionを上書き不可
8. catalog identityのcurrent一致、accepted predecessor一致、future-like、任意unknown、revision一致hash改変。
   predecessorだけcurrent graph再検証+atomic migration、他はlanguage write 0。revision文字列の大小比較0
9. header options=enabledかつavailable tupleだけ+active pin
10. non-default zh-Hans/ko profile
11. legacy upgradeは旧zh→zh-Hansをlossless移行するがkoを自動checkしない
12. 57件検索はlabel/endonym/alias/地域に一致し、全選択actionなし。status/mode/path chipとbadge集約がpair相対である

### Phase B: controller/settings pure

`tests/languageController.test.ts`:

1. loading/needs_setup中Start拒否、ready後許可
2. setup/profile/pair/mode/revisionの1 command・1 write、再起動でpreferred mode保持
3. save failureでsnapshotRevision/readyを進めない
4. stale expectedSnapshotRevision、stale meeting_startは開始0件、古い応答で巻戻らない
5. meeting中profile saveはsnapshotRevisionだけ進み、activeEpoch/pair/session/PCM/backfill不変
6. active除外はpin、meeting endでdesiredへ収束
7. rapid ja→en→ko→zh-Hansは最新だけcommit
8. local applied/cloud pendingのdegraded表示、cloud not_requiredのlocal-only完了
9. current readyだけapplied、201/stale readyは不可
10. stop/terminalでtimer・retry・ready復活0
11. pinはcommitted/pending/localApplied/cloudAttempt/cloudApplied各tupleの言語和集合から導出し、stable後にold pin解除
12. slow start prepare中のsave/change/二重Start/Stop/quitで旧pair POST 0、meeting最大1、失効resource close
13. local prepare中のT102 timer/credited wakeはpending pair POST 0
14. cloud ready先着はcommit 0、local failure時new cloud close+old cloud回復
15. Commercial local modeはcloudPath none、relay timer/session 0
16. future language subtreeを非言語settings保存がbyte-equivalent保持
17. 初回startはnoneならlocal appliedでstable、direct/relayならcloud pending→ready/degraded/terminal
18. CLOUD_TERMINALでtimer/token停止、後続ready/credit 0、terminal copyに「再接続中」なし
19. 初回local prepare failure/throw/timeoutはidle、meeting/cloud session 0、resource close、success通知0
20. Personal directのcredential missing/invalidはterminal+local継続、自動retry 0、設定修正event後だけ再評価
21. quota wakeは`cloudAttempt`だけを不可分に取得。catalog AのB/e2 attempt中にprofile/current catalogがBへ更新されても、
    初回/rapid/T102 POSTはA identityを送る。A/e1 committed→B/e2 attempt→C/e3 pendingではbarrier前B/e2、
    C/e3 authorization後だけC/e3のcatalog identity+selectionを送る。initial cloud-onlyのPOST後ready前、old→cloud-only switch後のWS/402もcurrent attemptを再試行
22. requested-only crash、rapid supersede、failed後も同一meetingでepoch再利用0（次値=max log epoch+1）
23. cloud-only pairはlocalApplication not_requiredでStart/switch成功。cloud fail中もcapture/AudioJournal継続、翻訳/TTS 0
24. current pairはListenのみ、target pairは逐次のみのfixtureでもpair+modeを1 atomic commandで変更でき、中間session 0
25. local+cloudは各applicationの両方向IDを別々に保持し両方currentでだけjoin。local-only/cloud-onlyは不要側ID 0、片側stale IDは開始/commit 0
26. compile-time fixtureでlocalAppliedへcloud fact、cloudAttempt/cloudAppliedへlocal fact、catalog欠落application factを代入不可
27. no-switch crashはmeeting.json v2 baselineからe1 full selectionを復元し次epoch=2。開始後Settings preferred変更でも不変、
    初区間exportはmode/application IDsを保持。baseline write失敗はmeeting/cloud POST/success 0、legacy pair-onlyはimplicit e1でmode捏造0。
    baseline presentでpartial/future version/activeEpoch≠1/application ID不整合ならraw保持、settings fallback/resume/session 0。
    current/accepted predecessor identityはexact artifactで復元、retired/policy denyはblocked、unknownはupdate required、known revision hash改変はcorrupt
28. hydrateはgenerationごとに10秒deadline 1本。timeout/throw/abortでread_error、late resultの保存/ready push 0、
    retry連打は新generation 1本、再起動は未完了generationを復元せずdisk正本から開始
29. setup progressはmain-owned version付き別fileへatomic write。close/`Command+W`はflush ACK後だけ終了し、
    write失敗はwindow維持+error focus。`Command+Q`は8秒deadline内で再試行後、失敗/timeoutでも終了し成功表示0。
    次回は直近成功checkpointを復元し、完成settingsがあれば残存progressを削除
30. progressのcurrent/accepted predecessor exact identity、known hash mismatch、unknown/future revision、policy denyを
    それぞれ復元/整合性error/update required/修復へ分類し、fallback・raw上書き・Start 0。complete commit成功時にclearし、
    commit後clear前crashでも完成settingsを優先

### Phase C: component/a11y/parity

DOM testに必要な最小dev dependencyとして`@testing-library/react`、`@testing-library/user-event`、`jsdom`、
実buildのvisual/AX検査に`@playwright/test`を追加してよい。lockfileを更新する。独自の脆いDOM文字列parserで代用しない。
`vitest.config.ts`は`tests/**/*.test.ts`と`tests/**/*.test.tsx`を両方収集し、前者をnode、後者をjsdom
environmentで実行するprojectを定義する。`npm test`のcollectionでどちらかのprojectまたは下記`.tsx` suiteが0件なら
成功扱いにしない。renderer setupは各testで複製せず共通setup fileへ置く。

`tests/languageSetup.test.tsx`:

1. 3 stepをkeyboardだけで完走、戻るとdraft保持
2. 専用in-window setup routeに`dialog`/`aria-modal`/focus trap/backdrop 0。window close/`Command+W`は
   flush ACK後だけ終了し失敗時window維持。`Command+Q`は8秒内再試行後に必ず終了し、成功表示0、次回は直近checkpoint。
   profile complete/Start許可0
3. validation summary/focus/describedby/live status
4. unsupported OS localeは未選択
5. save pending二重押下1 command、失敗で入力保持
6. headerはenabled+available tupleだけ、auto/candidateなし。`相手の言語`→`自分の言語`の2 selectを常設し、
   結合ラベル、mode表示、`使い方`select、opener、popoverを置かない。select 1操作を変更後pair+current modeの
   1 commandで適用し、中間session 0、pending二重操作0、same-language option disabled、失敗時は元のpairへrollbackして再試行
7. Step 3はpair+初期modeを同じdraftで選び、effective path unavailableなら完了不可、保存後再起動でpreferred mode保持
8. settingsはcheck済み/おすすめ/地域filter/57件検索/追加/削除/primary/default preview。重複0、0件copy/clear、
   preferred mode control、availableとbusiness badgeを非色依存で表示。Listen-only→逐次-onlyのdefault変更もpair+modeを
   1 command/1 writeで保存し、会議中activeEpoch不変、CAS/save failureでdraft保持、再起動でmode保持
9. meeting recovery panelはcorrupt/future/catalog update/policy blockedの固定copyと許可actionだけを表示し、raw値0。
   initial focus、aria-live 1回、keyboardで履歴/新しい会議/更新確認へ移動し、両edition normalized fixtureで同一
10. same languageのprofile/header commandは拒否し、理由を表示
11. VoiceOver順序、200% zoom相当viewport、400% text spacing、reduced motion class
12. Personal/Commercial同fixtureのnormalized DOM一致（jsdomを実AX treeと呼ばない）
13. invalidは修復、futureは更新案内+上書き不可、read errorは再試行、integrityは再導入、policy blockは
    再選択という別copy/action
14. primary変更でprimary別draft保持、非互換summary、default null、focus移動、暗黙fallback 0
15. ja/en→ko/jaをinvalid中間draftのまま編集でき、適用前session 0、1 command、Escape/cancelで変更0、
    openerへfocus return、適用失敗時draft保持
    （A/B→C/DでA/D・C/B未verified、C/Dだけverifiedのcross-edge fixtureを使う）
16. catalog migration通知receiptはatomic profile saveと同じrevisionで保存し、再起動時の重複通知0
17. hydrate loadingは固定copy、`aria-busy`、live通知1回、Start/言語操作0。10秒直前の成功はready、
    10秒timeout/throw/offlineはread errorへ進み、late resultによるsave/ready/Start 0
18. `再試行`連打は新hydrate 1本、古いgenerationは無視。error→loading→needs_setup/readyでfocusを
    error見出し→遷移先見出しへ移し、再起動はdisk正本からgeneration 1
19. `CapabilityMatrix`はcaption、scope付きrow/column header、path+mode+状態の完全なaccessible name、
    checkboxのsummary `aria-describedby`を持ち、status cellのtab stop 0。詳細buttonの展開/収納はkeyboardだけで可能
20. 320 CSS px reflowでsetup route/pageの二方向scroll 0、sticky CTAによるfocus/control遮蔽0。全操作の
    `:focus-visible`と24×24 target/spacingをgeometry + system light/dark双方の固定ダークtheme screenshotで検証
21. Vitest collection結果に`languageSetup.test.tsx`が必ず含まれ、jsdom projectで実行される。
    `.test.ts`のmain/pure testはnode environmentのままである
22. Headerは常時`相手の言語`→`自分の言語`の2 selectだけを表示し、combined opener/mode/popover 0。
    1 select変更=変更後pair+current modeのatomic command 1回、same-language option disabled、pending pair表示中は両control disabled
23. Header command失敗はcurrent pairへrollbackしてinline alertを出し、control再有効化後に同じ変更を再試行できる。
    stale/late応答が別generationのcommitted/pending selectionを巻き戻さない
24. progress saveはrevision CASとstep invariantを検証し、rapid inputは1 in-flight+latest coalesceで連番保存する。
    stable-key JSON+LF UTF-8 canonical equality、stale/late ACK、sequence内容違い再利用、response loss同内容再送、
    rename前/後crashでdraft/revisionが巻き戻らない。file不在だけrevision 0、persisted 0はcorrupt
25. close/Cmd+Wのflushはclose要求時の最新sequence+revision一致ACKだけでteardownする。write/flush失敗、stale ACKでは
    window/draftを維持し、Cmd+Qだけは8秒guardを優先する。malformed/truncated/schema/step不整合はcorrupt、I/O、catalogの
    各分類を混ぜず、storageVersion欠落/非数値/1未満はcorrupt、数値>1はfuture read-only。corrupt resetはraw SHA一致、
    atomic quarantine rename+directory fsync成功ACK後だけfresh revision 0へ進み、stale SHA/失敗/rename前crashではraw/UI保持、
    rename後ACK lossは再hydrateでfileなしrevision 0となる。futureにはreset 0
26. hydrate retryはfailed generation一致時だけ次generationを1本開始する。連打、stale command、timeout後のlate result、
    旧window pushはsave/ready/focus/Start 0で、current generation成功だけが遷移する

visual/Electron fixture:

- fresh Step 1/2/3、validation、save error
- Settings idle/active pinned
- Header normal/switching/degraded
- Header 2 selectのorder/value、same option disabled、pending disabled、rollback/retry、combined opener/mode/popover不在
- Personal/Commercial normalized screenshot diff

`tests/e2e/sharedUiParity.e2e.ts`のlanguage suiteをPlaywright Electronで実行し、
`JIDO_E2E=1 && NODE_ENV=test && !app.isPackaged`をすべて満たす時だけ
`JIDO_LANGUAGE_FIXTURE`による読取専用normalized
snapshot注入で両buildを起動する。desktop viewport `1440x900`とreflow viewport `320x900`、device scale factor 1、
system appearance light/dark双方で自動反転しない固定ダークtheme、locale `ja-JP`、reduced motion、animation/caret停止を固定する。200% zoom caseは
`720x450` CSS viewport相当を別caseとして持つ。Playwright accessibility snapshotとPNG pixel diff
（許容0.1%、差分画像必須）を
`test-results/language-parity/{personal,commercial,diff}/`へ保存する。比較rootは共通
`LanguageSetupRoute`、`LanguageHeaderControls`、`SettingsLanguageSection`だけとし、周囲のedition固有account/
credential UIを比較対象へ入れない。fixture envをproduction/package buildで検出したら起動を失敗させる。
言語データ/action結果は同fixtureに固定する。shared runner全体は`npm run test:e2e:ui-parity`、language suiteの
安定aliasは`npm run test:e2e:language-parity`とする。Wizard Step 1/2/3、loading、timeout/error/retry、offline、
app restart、検索0件、
Settings、Header normal/switching/degraded、CapabilityMatrix、focus順/復帰を両system appearanceの固定ダークtheme/全3 viewportで比較する。
Header suiteは2つの明示label/selectの実AX、順序、current/pending値、disabled、atomic command、rollback/retry、
combined opener/mode/popover不在も両editionで比較する。
Playwright accessibility snapshotをmacOS VoiceOver実機検証の代替にはせず、VoiceOverはPM release gateに残す。

### Phase D: runtime switching/log

`tests/speakLanguageSwitch.test.ts`、`tests/relay.test.ts`、`tests/sessionLog.test.ts`:

1. idle/recording/translating/speaking/live各phaseの境界
2. phrase/utterance内にtarget 2言語が混在しない
3. old unsent response cancel、raw voiceへの暗黙復帰0
4. pending PCMへactiveEpoch、new clientへold epoch送信0
5. new activeEpoch PCMのready後drain、AudioJournal drop=0
6. Personal direct/Commercial relayのcurrent/stale ready、retryable/terminal fail、local継続
7. quota中ko/zh-Hans変更→local applied前はold pair、適用後はcurrent activeEpoch、old backlog送信0、simul idle
8. forbidden/frozen/nonretryable 4403/catalog_stale/unsupported_language_pairで言語commandがretryを復活させない
9. append-only language_pair_changed全6 stage、requested-only crash fold、旧log互換、export履歴
10. local-onlyはLOCAL_APPLIEDでstable、local prepare失敗はold pair維持、stale startは会議0件
11. controlled live swap成功だけ自動再開、swap中degradedはS39-4/T102どおりidle
12. engine-local `language_switch_cloud_gap`とwire `translation_gap`のproducer/metricを混同しない
13. pair変更とmode-only swapはいずれもnew activeEpoch。v2 selection eventでmode/application IDまでfoldし、
    eventVersion出力、mode-only requested-only/applied後crash、pair+mode同時変更、v1欠落/partial v2/future versionを
    規定どおり復元または非適用。profile保存だけactiveEpoch不変
14. 全session POST（初回/通常/rapid/T102復帰）の`meeting_language !== auto`とruntime拒否

S11-1/S11-3の旧「発話中もsession.updateが即時targetを変える」期待はS11-7で明示置換済みのため、
IDと変更理由を残してutterance/phrase境界期待へ置換してよい。それ以外の既存testは削除・弱体化せず、
S39-5/T102 testの意味を弱めない。

### Phase E: package/E2E

1. fresh userData: wizard完了前Start IPC拒否→完了→ja/en会議開始→再起動でwizard省略
2. legacy concrete settings: draft保持→確認→再起動
3. legacy auto: warning+具体的相手未選択ではStart不可
4. corrupt/future settings:上書きなし
5. ja↔en、zh-Hans↔ja、ko↔ja fixture、基本と相手が同値・未検証edgeの不正拒否
6. meeting中profile editでcapture/segments/minutes/session不変
7. live/逐次中Header切替、rapid switch、forced relay failure
8. quota_exhausted中pair変更→credited→current ready
9. Personal/Commercial build/preflight、同一UI fixture
10. existing V1/V2/V5/V8/V11/V12無退行

## 12. 実装順

1. root多言語対応仕様、T105 dependency、SPECS/R26のtest名と現コードを再照合
2. Phase A tests red→catalog/profile/migration
3. Phase B tests red→main controller/settings gate
4. Phase C tests red→wizard/settings/header共通UI
5. Phase D tests red→runtime activeEpoch/PCM/log
6. Phase E、`npm test`、`npm run typecheck`、`npm run check:docs`
7. Personal/Commercial buildと`npm run preflight:dist`
8. T105のproduction manifest/ko contract/品質証跡greenを確認
9. PM実機受入（VoiceOver、200%、fresh/upgrade、逐次/live、quota復帰）

Phase A/B/Cを先に完成させても、Phase Dのruntime安全が緑になるまでT104全体を「実装済み」としない。

## 13. 受け入れ条件

- 新規利用者は自分/使用/相手言語を明示確認し、未完了・保存失敗時に会議を開始できない
- 初版UI/新profileにautoがなく、暗黙の英語fallback経路が通訳先決定から消える
- headerにはenabledかつavailable tupleだけ（Known active meeting pinを明示例外）
- 設定変更が進行中meetingを変えず、Header明示変更だけがlive pairを変える
- desired/preferredとcommitted/pending/localApplied/cloudApplied EpochPairが型と表示で区別される
- capture/AudioJournal/議事録/meeting ID継続、old activeEpochの新pair送信0
- 逐次1発話/live1phraseに複数target言語が混在しない
- meeting終了、terminal error、rapid switch、quota復帰でstale sessionが復活しない
- profile/言語履歴が再起動後に再現でき、過去dataを壊さない
- Personal/Commercialの共通UI/a11y/parityが緑
- 57 metadata fixtureの検索/status UI、T105後はja/en/zh-Hans/ko production E2E、T106後はWave rollout、
  既存E2E、test/typecheck/docs/build/preflightが緑

## 14. 独立監査の反映

2026-08-20に3 agentでread-only監査を行い、次を本packetへ反映した。

- UX: 母語ではなく主に話す言語、autoと通訳先の分離、方向preview、same-pair拒否、a11y
- UI parity: hydration state、runtime validation、future schema保護、shared catalog/component、main snapshot正本
- runtime境界: desired/runtime分離、snapshotRevisionとactiveEpoch、phase境界、PCM epoch、T102適用済みpair、language history

上記の4言語版はUX/runtime、UI parity、engine↔server境界の3系統で3/3 GOだった。2026-08-20の追加ユーザー決定で、
57 target metadataの常時検索、mode/path能力、`release_available/business_verified`二段階、重点市場Wave、T106 dependencyへ
改訂したため、旧GOを57言語版のGOとして流用しない。改訂後の独立監査結果は本節へ追記してから着手判定を更新する。

2026-08-21、57言語版へ追加のWCAG/HIG・setup route・未完了progress永続化裁定を反映した現版について、
最終独立監査 GPT 3/3 + K3 GO（BLOCKER 0 / P1 0）を得た。TDD着手可であり、実装と実音声評価は未着手である。

## 15. 完了報告に含めるもの

- 変更ファイル一覧
- red確認と最終test結果（新規case名・件数）
- migration matrixの実測結果
- Personal/Commercial parity結果
- fresh/legacy/corrupt/futureのE2E結果
- ja/en/zh、逐次/live、rapid、quota復帰の結果
- `npm test` / typecheck / docs / builds / preflight結果
- PM実機待ち（VoiceOver、200% zoom、実音声phrase境界、upgrade端末）
