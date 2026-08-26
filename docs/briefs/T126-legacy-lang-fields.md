# T126: legacy言語フィールドの撤去とV1痕跡検出の限定

**発行**: PM(Claude) 2026-08-26 / **実装**: Codex CLI(`gpt-5.6-sol`) / **wave**: [T113](T113-ssot-refactor-wave.md)

## 0. なぜ(CORE-0b)

言語の正はlanguage-preferences-v2へ移行済みだが、`DEFAULT_SETTINGS`に`myLang:'ja'`/
`meetingLang`が残り(types.ts:115-116)、`loadSettings`は`{...DEFAULT_SETTINGS, ...migrated}`、
`saveSettings`は全量書き(settings.ts:50,88)のため**settings.jsonに言語フィールドが常に
書き込まれ続ける**。一方`LanguagePreferencesStore.hasLegacyPair`(:59-61)は
`typeof value.myLang === 'string'`でV1痕跡と判定し、settings.jsonのmtimeを「V1更新時刻」として
返す→APIキー保存等の**無関係な設定保存のたびに**次回起動で「旧バージョンで言語設定が変更された
可能性」という虚偽警告+preferences-v2の毎回書き直し(revision+1)が起きる。

付随: `autoTitleMigration.ts:37`が化石値`loadSettings().myLang`を現役で読み、
過去会議の自動命名言語を既定'ja'で決める。

## 1. 対象ファイル(これ以外を変更しない)

| 種別 | パス |
|---|---|
| 変更 | `src/shared/types.ts`(UserSettingsから`myLang`/`meetingLang`を撤去 or deprecated隔離) |
| 変更 | `src/main/settings.ts`(DEFAULT_SETTINGS・mergeSettingsPatch・toSafeSettingsの整合) |
| 変更 | `src/main/language/LanguagePreferencesStore.ts`(V1痕跡判定の入力限定) |
| 変更可 | `src/main/language/LanguagePreferencesService.ts`(hydrateOnceのfingerprint比較部) |
| 変更 | `src/main/autoTitleMigration.ts`(言語の読み口をpreferences v2由来へ) |
| テスト | settings系・LanguagePreferences系テスト |

## 2. 仕様ID / 関連CORE / 関連AP

言語正本の移行仕様(SPECS.mdのV2 preferences節)を実装前に必読。CORE-0b(V1検出の前提=
「settings.jsonの言語フィールドはV1だけが書く」が崩れているのに検出式が残った、が本件の根因)。

## 3. 設計指示

1. `UserSettings`型から`myLang`/`meetingLang`を削除する。読み込み時の後方互換
   (旧settings.jsonに残る値)はloadSettingsの移行処理で**読み捨て**、saveSettingsが
   **二度と書かない**ことを保証する(全量書きの対象から外れる)。renderer/SafeSettingsへの
   露出も消す(監査時点でrendererの現役読者はautoTitleMigration以外に無いことを確認済みだが、
   grepで全数確認すること)。
2. V1痕跡検出(`hasLegacyPair`/`latestV1Mtime`)は、settings.jsonを対象から外すか、
   「言語フィールドが**実在しかつ書き込みが止まっている**ファイル」だけを見る形に限定する。
   専用ファイル(`language-settings.json`)側の検出は現状維持。
3. `autoTitleMigration`の言語はpreferences v2のスナップショット(または相当の読み口)から取る。
   hydrate前に走る場合のフォールバックは既存の既定言語決定(index.tsの
   `preferencesToListenOptions`相当)と同じ値を使い、**新しい既定値を発明しない**。
4. 新規ユーザー(V1ファイルなし・fingerprint null)で虚偽警告が出ないこと。

## 4. 受け入れ条件

- 新規テスト:
  1. 無関係な設定保存→再起動相当のhydrateで`v1_modified_after_rollback`が発行されない(red→green)
  2. saveSettings後のsettings.jsonにmyLang/meetingLangが含まれない(red→green)
  3. 真のV1痕跡(旧language-settings.jsonの更新)は引き続き検出される(非退行)
  4. autoTitleMigrationがv2の言語で命名する
- `npm test` / `npm run typecheck` 緑。

## 5. 文書

SPECS/ANTIPATTERNS変更禁止。最終報告に更新案を含める。
