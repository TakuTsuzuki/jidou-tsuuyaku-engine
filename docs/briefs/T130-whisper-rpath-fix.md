# T130 — whisper同梱バイナリのrpath可搬化+ロード可能性smoke(W1・ship blocker)

## 背景(監査所見W1、実行で再現済み)

`vendor/whisper.cpp/build/bin/whisper-server` のLC_RPATHが、materialize時の
`mkdtempSync(join(tmpdir(),'jido-whisper-release-build-'))` ビルドdir(finallyで削除済み)を
指したまま固定されている。実行すると dyld が `@rpath/libwhisper.1.dylib` を解決できず即abort。
資産検査(`scripts/check-whisper-release-assets.mjs` → `verifyWhisperReleaseAssets`)はsha256
バイト一致しか見ないため、**壊れたバイトを正として合格させる**。顧客Macではローカルモード全部+
クラウドのwhisper縮退経路(R25)が全滅する。

## 対象ファイル(これ以外の変更禁止)

- `scripts/materialize-whisper-release-assets.mjs`
- `scripts/whisper-release-assets-lib.mjs`
- `scripts/check-whisper-release-assets.mjs`
- (必要なら)新規テスト `tests/whisperReleaseAssets.test.ts`(純ロジック部分のみ。ビルド実行はテストに含めない)

## 関連CORE / AP / 仕様

- CORE-0(インスタンスでなくクラス: 「同梱Mach-Oのロード可能性」を検査対象クラスにする)
- R25(whisper縮退はクラウドモードの生命線)
- AP該当なし(本件が新規AP候補。ANTIPATTERNS追記はPM側で実施するので触らないこと)

## 実装要求

1. **rpath可搬化**: materialize時、staging へコピーした `whisper-server` / `whisper-cli` の
   LC_RPATHから絶対tempビルドパスを除去し、`@loader_path` を追加する
   (`install_name_tool -delete_rpath <temp> -add_rpath @loader_path`相当。dylib群は同一dir同梱)。
   sha256計算・manifest生成は**書き換え後のバイト**に対して行う。
2. **ロード可能性検査**: `verifyWhisperReleaseAssets`(またはcheckスクリプト)に以下を追加:
   - `otool -l` でLC_RPATHを列挙し、`@loader_path` 系以外(絶対パス)が1つでもあればFAIL
   - `whisper-server` を実際にexecして dyld ロード成功を確認(例: `--help` 実行で
     「Library not loaded」を含まず終了すること。listenしない引数で短時間に終わる形にする)
3. **既存の壊れた資産からの回復**: materializeの reuse 分岐(target存在時)は、検査FAILなら
   例外で止めず**再ビルドへフォールバック**する(既存のbackup/rename機構を使う)。
4. adhoc署名の要否: install_name_tool後にコード署名が無効化された場合は `codesign -s -` で
   再ad-hoc署名してからshaを固定する(macOSのarm64はunsigned Mach-Oを実行できない)。

## 受け入れ条件

1. **負のoracle**: 修正前の壊れたバイナリ(現行 `vendor/whisper.cpp/build/bin/whisper-server`)に
   対して新検査がFAILすることを、実行ログで示す
2. `node scripts/materialize-whisper-release-assets.mjs` が再ビルド→新資産で成功し、
   直後の `node scripts/check-whisper-release-assets.mjs` がPASS
3. `vendor/whisper.cpp/build/bin/whisper-server --help` 相当がdyldエラーなしで実行できる
4. `otool -l vendor/whisper.cpp/build/bin/whisper-server` のLC_RPATHに絶対パスが無い
5. `npm run typecheck` / `npm test` 全緑(worktreeの既知環境失敗3件を除く)
6. コミットは対象ファイルのみ明示add。push禁止
