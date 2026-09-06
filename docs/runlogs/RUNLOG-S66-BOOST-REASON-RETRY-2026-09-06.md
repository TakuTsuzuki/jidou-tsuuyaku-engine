---
id: engine/runlog-s66-boost-reason-retry-2026-09-06
type: review
status: active
tags: [ui, billing, translate]
updated: 2026-09-06
---

# RUNLOG — S66 Boost不可理由の常時表示と失敗訳の再試行(実画面証跡)

> **役割**: [S66-1 / S66-2](../SPECS.md)の実装が、両theme・両UI言語・広幅/compact幅の実画面で
> 「一文+一action」を隠さず出すことを、rendererだけを起動した実描画で記録する。
> **限界**: Electron本体・main processは動かしていない(下記「E2Eの状況」)。

## 方法

- rendererの`HeaderBar`と`TranscriptPane`を本番と同じ`style.css`・`UiLanguageProvider`・
  `LanguagePreferencesProvider`配下でvite単体起動し、`MeetingProcessingState`のfixtureを
  `boostAvailability`が返す各variantで描画した(cockpit IPCなし=effect 0)。
- Playwright(headless Chromium)で`prefers-color-scheme`と`navigator.language`を切り替えて撮影。
  console/pageerrorは全撮影で0件。
- 撮影fixtureは一時的なharness(`.harness-s66/`、未コミット)で、状態の正本は
  `src/shared/processingState.ts`のみ。renderer側に理由文の生成器は無い。

## 証跡(`test-results/s66-boost-reason-retry/`)

| ファイル | theme / 言語 / 幅 | 見えるもの |
|---|---|---|
| `ja-light.png`, `ja-dark.png` | light・dark / ja / 1280px | entry 5種(APIキー未設定・APIキー拒否・未ログイン・利用時間なし・オフライン)、degraded 2種(STT縮退・利用枠なし)、available(理由なし)。発言ログのfailed行2件(zh→ja rate-limited、me ja→zh dependency-unavailable)+「再試行」、running行、done行 |
| `en-light.png`, `en-dark.png` | light・dark / en / 1280px | 同上の英語文言(理由文・action label・失敗理由文がすべて英語) |
| `ja-dark-compact.png`, `en-light-compact.png` | dark・light / ja・en / main-region 760px | compact grid(≤800px container)で`.performance-toggle small`は非表示でも、理由+actionが独自行として残り、statusの下に重ならず並ぶ(初回撮影で`grid-row: 3`固定がstatus行と重なった事故を、auto-placementへ変えて閉じた) |

## E2Eの状況

- `npm run test:e2e`: worktreeでは`data/models`不在→symlink後、`vendor/bin/audio-play`不在で
  preflight停止(gitignoreの配布helperは本treeにしか無い)。本treeは開発appが8299を保持中のため実行不可。
- 代替: `npm run test:listen`(本treeのwhisper-serverをsymlinkで参照)= `done: final observed ✅`。
- Electron実機での操作確認(Boost押下→理由別分岐、再試行→queued→done)は未実施。手順:
  Personal buildでAPIキー未設定のまま起動→Headerの「APIキーが未設定です [設定を開く]」→
  設定を開く/キー保存後に理由が消えることを確認。翻訳失敗は`OPENAI`を無効キーにして会議開始→
  failed行の「再試行」→有効キーへ直して再試行→訳が入ることを確認。
