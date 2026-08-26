# T116: TS⇔Swiftヘルパー境界の契約統一(デバイス特定・フォーマット検証)

**発行**: PM(Claude) 2026-08-26 / **実装**: Codex CLI(`gpt-5.6-sol`) / **wave**: [T113](T113-ssot-refactor-wave.md)

## 0. なぜ(CORE-0b)

TS⇔Swiftプロセス境界が二重定義帯になっている:

1. **デバイス特定の二重解決**: TSは`resolveVirtualMicName`(正規化+完全一致優先)で名前を確定するが、
   その名前を部分文字列としてヘルパーへ渡し、Swift側が`localizedCaseInsensitiveContains`の
   列挙順先勝ちで**再解決**する(audio-play.swift:29-43 / audio-feed.swift:50-86 /
   audio-record.swift:38-57は完全一致→部分一致の第3変種)。audio-setupだけUID方式。
   名前に「NinjaMic」を含む別デバイス(ユーザー作成の集約等)が先にあると、TSの選択とSwiftの実対象が
   食い違い、**AI音声が届かないのにTS側ログは正常**になる。
2. **フォーマット申告の未検証**: audio-tapは`{"ok":true,"format":"pcm16-16k-mono"}`を申告するが、
   `systemTap.ts`は`ok`しか見ない。Swift側の出力レート定数(tap 16k/800、feed 24k/480)はTS側定数
   (`shared/pcm.ts`、`voiceAgent.ts:6`)と独立に手書きされ、片側変更で幻覚訳・ピッチ異常になる。
3. **引数の省略依存**: MicFeedは全引数明示なのに、VoiceAgentはrate/chunkを渡さずSwift既定に依存
   (voiceAgent.ts:93)。同じヘルパーの2消費者で規約が不統一。

## 1. 対象ファイル(これ以外を変更しない)

| 種別 | パス |
|---|---|
| 変更 | `scripts/audio-play.swift` / `scripts/audio-feed.swift` / `scripts/audio-record.swift`(UID受け対応) |
| 変更 | `scripts/audio-tap.swift`(format申告の維持。必要なら申告の厳密化のみ) |
| 変更 | `src/main/speak/pcmPlayer.ts` / `src/main/audio/micFeed.ts` / `src/main/speak/voiceAgent.ts` |
| 変更 | `src/main/pipeline/capture/systemTap.ts`(format申告の検証) |
| 変更可 | `src/shared/pcm.ts` / `src/shared/virtualMic.ts`(UID解決の追加が要る場合) |
| 変更可 | `src/main/audioSetup.ts` / `src/main/helperProcesses.ts`(UID取得経路が要る場合最小限) |
| テスト | `tests/`配下の該当テスト(pcm/virtualMic/systemTap系) |

## 2. 仕様ID / 関連CORE / 関連AP

CORE-4(PCM16/16kHz mono)/ CORE-2(キャプチャ層は神聖=取込を壊す変更は縮退でなく起動失敗に倒す)/
CORE-0。AP-13(仮想マイク名解決)。tap内コメント(audio-tap.swift:254-257)の過去事故が同型。

## 3. 設計指示

1. **デバイス指定をUID優先へ**: TS側でデバイスUIDを解決して`--device-uid`(新引数)で渡し、
   Swift側は`deviceByUID`で厳密一致。後方互換として名前引数は残すが、UIDがあれば名前を使わない。
   3ヘルパー(feed/play/record)のデバイス解決コードは同一の関数形に揃える(コピペで一致させ、
   差分が出ない形にする)。
2. **format申告の検証**: systemTap.tsはready行の`format`を検証し、期待値
   (`pcm16-16k-mono`=shared/pcm.tsの定数から組み立て)と不一致なら**取込を開始せず**エラーで
   ヘルパー再起動系へ倒す(CORE-2: 黙って誤レートを流すことが最大の破壊)。
3. **省略依存の禁止**: voiceAgent.tsはrate/chunkを明示引数で渡す(micFeedと同じ規約)。
   Swift側の既定値は残してよいが「TS側は必ず明示する」ことをテストで固定する。
4. vendor/bin のビルド済みバイナリ更新はしない(PMが統合時に実機でswiftcリビルド・スモークする)。
   Swiftの変更はソースのみでよい。

## 4. 受け入れ条件

- 新規テスト(describeにCORE-4/該当S):
  1. systemTapがformat不一致のready行で取込を開始しない(red→green)
  2. voiceAgent/micFeed/pcmPlayerのspawn引数にrate・chunk・device指定が明示される
  3. UID指定時に名前部分一致へフォールバックしない(TS側の引数構築の検証)
- Swift側はユニット不可のため、`swiftc`がエラーなく通ること(`xcrun swiftc -parse`等の構文検証で可)。
- `npm test` / `npm run typecheck` 緑。実機受け入れ(`npm run test:tap` / `test:listen` /
  仮想マイク実測)はPMが統合ブランチで実施。

## 5. 文書

SPECS/ANTIPATTERNS変更禁止。最終報告に契約(引数・ready行)の一覧表とSPECS提案を含める。
