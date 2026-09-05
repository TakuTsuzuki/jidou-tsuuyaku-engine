---
id: engine/runlog-language-backfill-view-2026-09-03
type: review
status: active
tags: [ui, ipc, stt, translate, minutes, e2e]
updated: 2026-09-03
---

# 言語切替、再翻訳、発話表示のfocused監査

> **役割**: 言語選択の独立性、既存字幕の再翻訳順序、発話表示filterをK0、K2、K5、K6で監査し、修正と検証の証拠を残す。
> **更新条件**: 本作業の対象revision、所見、実装、検証結果、残課題が変わったとき。
> **仕様の正**: 現行挙動は[SPECS](../SPECS.md)へ置き、本runlogへ複製しない。

## AuditPlan

- **mode / decision**: `focused`。
  言語選択、会議中の既存字幕再翻訳、表示形式と発話者filterだけを判定する。
  製品全体のrelease readinessは判定しない。
- **frozen subject**: engine `master`の`5da37fa8ebf217a1c6d92bed13cb4a8666d4d856`、tree `9c212a26c25780bfd149c227188f0c6b9784a45c`。
  開始時cleanのrepo内worktree `.worktrees/language-caption-ui-v2`、branch `codex/language-caption-ui-v2`を使う。
  candidateはRED test、最小実装、文書同期、実画面証拠を含む最終commitで固定する。
- **scope**: selector、preferences永続化、runtime transition、既存字幕backfill、live発話との優先制御、revisionまたはgeneration、発話表示projection、renderer control、accessible name、320pxから1440pxまでのlight/dark表示を対象にする。
- **explicit exclusions**: 音声capture、AEC、STT品質、audio helper、meeting process、Personal app、YouTube、`/Applications`、server、drivers、課金、production、deployを変更または再起動しない。
- **authority / forbidden effects**: 隔離worktree内のsource、test、docs、使い捨てElectron profileとローカルtest processだけを変更または実行する。
  既存processの終了、既存worktreeのstash、reset、checkout、外部network、credential利用、provider送信を行わない。
- **critical journeys**:
  1. 自分または相手の片側だけを変更しても、反対側は変化せず、同一言語ペアを保存、復元、実行できる。
  2. 表示言語変更後の既存確定字幕はnewest-firstで再翻訳し、処理中の新着確定発話は未処理の古いbackfillより先に翻訳する。
  3. 連続する言語変更では旧revisionの結果を表示または永続化しない。
  4. 表示形式`訳＋原文`または`原文`と、発話者`両方`、`相手のみ`、`自分のみ`を独立に選択できる。
  5. 表示filterにかかわらず、議事録データは両レーンを保持する。
- **unacceptable losses / hard gate**:
  - L1: 片側の言語変更が反対側の明示選択を上書きする。
  - L2: 最新発話が古いbackfillの後ろへ滞留する。
  - L3: 旧revisionの翻訳結果が新しい表示言語へ混入する。
  - L4: 表示filterが保存データを削除する、または二つの軸を一つの状態へ混合する。
  - Gate C1: L1からL4のいずれかが再現するか、負例oracleが対象の誤実装を拒否しなければFAILとする。
- **boundaries / load-bearing facts**: renderer input、preferences、IPC、runtime language revision、translation scheduler、transcript store、view projection、DOM、accessibility treeを追跡する。
  不可逆な外部効果と金融境界はない。
- **selected passes**:
  - K0: revision、tree、dirty state、環境、権限、除外を固定する。
  - K2: selectorからruntimeと永続化までの言語truth lineage、backfill queueとlive arrivalの順序、revision fence、view projectionからDOMまでを追跡する。
  - K5: 片側不変、same-language、newest-first、live優先、stale結果拒否、直交filter、保存不変、accessibilityのRED、GREEN、負例変異、復元を実施する。
  - K6: 最大2ラウンドで差分と実画面を再監査し、新規BlockerまたはMajorが0の周で収束とする。
- **conditional modules**: 連続言語変更とlive/backfill競合はM2をtriggerする。
  状態空間をrevision、queue priority、arrival順へ限定し、交差testで検証する。
  個人データの実体を使わないためM5は選択しない。
  M1、M3、M4、M6は今回の変更境界に新しいリスクを導入しないため選択しない。
- **evidence**: code、test、git diff、NodeとElectronの実行結果、DOMとaccessibility assertion、使い捨てprofileの実スクリーンショット、SHA-256を使う。
  稼働中アプリ、実音声、実provider、production telemetryは証拠に使わず、必要な結論はunknownへ残す。
- **stop conditions / outputs**: 音声またはAEC processへの干渉、既存profileの再起動、外部provider、別repoの変更が必要なら停止する。
  出力はAuditPlan、K2 lineage、所見と同クラス列挙、REDとGREEN、K5負例、実画面証拠、K6収束、exact commitとtreeとする。

## K0 対象固定

| 項目 | 固定値 |
|---|---|
| subject repository | `/Users/taku/自動通訳くん/engine` |
| subject branch | `master` |
| subject commit | `5da37fa8ebf217a1c6d92bed13cb4a8666d4d856` |
| subject tree | `9c212a26c25780bfd149c227188f0c6b9784a45c` |
| isolated worktree | `/Users/taku/自動通訳くん/engine/.worktrees/language-caption-ui-v2` |
| candidate branch | `codex/language-caption-ui-v2` |
| original state | `master...origin/master [ahead 12]`、dirty差分0 |

作業対象はengineの隔離worktreeだけとした。
product root、server、driversのdirty差分を変更、stash、resetしていない。
Personal app、進行中meeting、audio helper、YouTube、`/Applications`、production、payment、deployを操作していない。

## K2 truth lineage

### 言語選択

`HeaderLanguageControls.change(field)`が編集対象のfieldだけをcommand化する。
`LanguagePreferencesService`はCAS revisionで保存し、`LanguageRuntimeCoordinator`が保存成功後にexact pairをListenと通訳runtimeへ反映する。
`changeSelfLanguage`は`otherLanguage`を保持し、other側commandは`selfLanguage`を保持する。
same-language pairはpreferencesで正常値として保存し、通訳featureだけを`not_required`とし、Listenと議事録を継続する。

### 既存字幕の再翻訳

`setLangsLive`が言語差分を受理した時点で`languageRevision`を同期的に進める。
`backfillTranslations`が直近100件の確定発話を`startMs`のnewest-firstでwork化する。
`translationWorkQueue`は同laneのliveをbackfillより先に選び、backfill同士はnewest-firstで選ぶ。
`TranslationWork`はtrack、origin、thread generation、language revision、sequence、targetsを捕捉する。
`isTranslationWorkCurrent`は翻訳delta、確定通知、状態、outcome、ContextStore、session segments、meeting logの副作用より前に旧workを拒否する。
remoteとmeは別laneのままとし、CORE-1の待ち行列分離を維持する。

### 発言ログ表示

`App`が`TranscriptDisplayPreferences={format,speakers}`を単一所有する。
`UserSettings.transcriptDisplay`が差分IPCと`settings.json`で保存され、読込時に軸ごとに正規化される。
`filterTranscriptSegments`が発話者だけを射影し、`transcriptLines`が表示形式だけを射影する。
`TranscriptPane`はcontrolled componentであり、元のsegments、ContextStore、session log、議事録入力を変更しない。
DOMは「発言ログの表示形式」と「発言ログの発話者」の独立したgroup nameと、各buttonの`aria-pressed`を持つ。

## 所見と是正

| ID | 重大度 | 所見 | 是正 | 状態 |
|---|---|---|---|---|
| F1 | Major | 既存backfillは`Map`挿入順で最古から複数workを即時投入し、新着liveの優先度を持たなかった | 独立laneの明示優先queueへ収束し、live優先とbackfill newest-firstを純関数化した | resolved |
| F2 | Major | 清書翻訳は`threadGeneration`だけを検査し、連続言語変更後も旧言語のdeltaと保存が通った | 受理時に`languageRevision`を進め、targetsをworkに捕捉し、全外部効果をrevision fenceの後ろへ移した | resolved |
| F3 | Major | 表示形式と発話者が単一`TranscriptView`と単一segmented controlに混じ、直交する組合せを表現できなかった | 二軸の明示状態、純粋射影、名前付きの二つのcontrolへ分解した | resolved |
| F4 | Minor | 旧UIの表示設定はcomponent local stateだけにあり、所有者と永続化境界がなかった | App所有のcontrolled stateと`UserSettings`の検証済み差分保存へ移した | resolved |

## REDからGREEN

変更前の対象testは4ファイル56件がPASSした。
要求oracleを先に追加したREDは4件であった。
backfillは「1件だけ実行中」の期待に対して3件同時投入となり、最初の入力は`oldest`であった。
revision oracleは旧`zh`結果の遅着送信を検出した。
UI oracleは二つのaccessible groupと「相手のみ」が存在しないことを検出した。
是正後は型検査と関連11ファイル250件がPASSした。

## K5 負例oracleと変異注入

修正後のコードへ一時的に次の誤実装を注入した。

1. liveとbackfillの優先度を反転した。
2. backfillの新旧順を反転した。
3. `languageRevision`検査を除去した。
4. `remote`表示filterを全件通過にした。

対象3ファイル44件のうち、狙った5件がFAILし、他39件がPASSした。
検出内訳はlive優先、newest-first、integration順序、revision fence、remote filterの5件であった。
変異を同じ`apply_patch`で復元し、型検査と関逡250件のPASSを再確認した。

## 実Electronの視覚とaccessibility証拠

専用E2Eは使い捨て`userData`と`JIDO_E2E_UI_PARITY=1`を使い、Personalのtest buildだけを起動した。
Start、音声capture、AEC、実providerを呼ばず、mainからrendererへ合成transcriptイベントだけを送った。
HTTP/HTTPS requestは0件であった。
専用app windowは1枚だけであり、E2Eが所有するprocessだけを終了した。

| 状態 | viewport | appearance | 証拠 | SHA-256 |
|---|---:|---|---|---|
| empty | 320×900 | light | `test-results/ui-ux/transcript-display/empty-light-320x900.png` | `2e6a0cc8563d4aefbf5851cc4ecf82cff942a961e0e2605cea7eb37cd27c2ff3` |
| loading | 934×811 | dark | `test-results/ui-ux/transcript-display/loading-dark-934x811.png` | `8bdb1a7aaee5c2d29eb54a187177f17366ac6ce290aa3626ac1256b71691088d` |
| active | 1440×900 | dark | `test-results/ui-ux/transcript-display/active-dark-1440x900.png` | `47c84ce70cde6f7b1c03894811e44432c6eb6f9ea6499603b385008195b3bb51` |
| active | 320×900 | light | `test-results/ui-ux/transcript-display/active-light-320x900.png` | `e1dfb0500c1b315a148b6392c87733274b8fc2199441e6da5126227e822e2808` |

各viewportでdocumentの横幅はviewport以下であり、5buttonは左右境界内、28px以上、center hit-test成功であった。
Tabで表示形式の次buttonへ移動し、Spaceで表示形式と発話者の両方を切り替えた。
`aria-pressed`の更新、相手laneの非表示、自分laneの維持、`settings.json`の保存、renderer reload後の復元を実画面で確認した。

## 検証結果

| 検証 | 結果 |
|---|---|
| `tsc --noEmit` | PASS |
| 言語独立、same-language、runtime交差、queue、revision、view、settingsの11ファイル | 250 PASS |
| `transcriptDisplay.e2e.ts` | 1 PASS |
| 変異注入 | 狙った5 FAIL、復元後250 PASS |
| full Vitest | 197 filesと1812 PASS、2 SKIP、7 filesの14 FAIL |
| engine `check-docs.mjs` | 今回差分の違反0、隔離worktreeに原価calibration証拠がない既存4リンクでFAIL |
| product root `check-docs.mjs` | componentを持たないCodex隔離rootの既存リンク欠落79件でFAIL |

full Vitestの14 FAILは本差分の失敗ではない。
4件はmanaged sandboxが`/tmp/*.sock`のlistenを`EPERM`で拒否し、3件はportを使うserverPoolがtimeoutした。
残り7件はengine内`.worktrees/<topic>`配置で`../server`、`../drivers`、非追跡release assetへの相対パスが存在しないためである。
現在進行中の音声実機テスとserver/driversへ干渉しないことを優先し、これらのport・asset・repo横断testは再実行していない。

## K6 収束

### Round 1

K2でF1からF4を確定し、REDから最小実装へ進んだ。
最初のElectron E2Eはloading文言の期待を`Japanese`としたtest fixtureの誤り1件だけでFAILした。
製品実装は変えず、実際の`LANG_LABEL.ja=日本語`に期待を合わせてPASSした。
目視で320pxの折り返し、934pxと1440pxの整列、light/dark、empty/loading/activeを確認した。

### Round 2

同クラス探索でnormal arrival、backfill、retry drain、provider drain、segment mergeを同じtranslation queueとfenceへ収束した。
言語選択のHeader、Settings、persistence、runtime transitionは既存の単独field commandとrevision/epoch testが保護しており、追加の一括stateを作っていない。
変異注入は重要な4種類の誤実装から5失敗を生成し、oracleの感度を確認した。
復元後の差分、型検査、関逡test、視覚証拠に新規BlockerまたはMajorは0件である。
別modelの独立実行はこのsessionのagent実行制約で行っていない。
代わりに要求から独立に作った負例oracle、変異注入、実Electronの反証を使用した。

## 判定

本focused scopeのGate C1はPASSである。
F1からF4はすべてresolvedであり、対象境界の新規BlockerとMajorは0件である。
full suiteの14件は隔離worktreeとsandboxの外部条件による未検証として残し、製品全体のrelease readinessは判定しない。
