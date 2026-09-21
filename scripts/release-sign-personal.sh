#!/usr/bin/env bash
# Personal 配布 artifact: Developer ID 署名(inside-out、Hardened Runtime、secure timestamp)→ DMG → 公証 → staple → Gatekeeper 検査。
#
#   bash scripts/release-sign-personal.sh [--app dist/personal/mac-arm64/自動通訳くん.app] [--out dist/personal/release] [--profile jidotsuyaku-commercial-notary]
#
# 前提: electron-builder の成果物(finalize-signature.sh の署名は張り替える)、vendor/drivers/NinjaMic.pkg が署名済み
#       (系譜 schemaVersion 2、distributionAllowed: true)。broker/ceremony は使わない。証跡は <out>/release-evidence.json。
set -euo pipefail
cd "$(dirname "$0")/.."
app="dist/personal/mac-arm64/自動通訳くん.app"; out="dist/personal/release"; profile="jidotsuyaku-commercial-notary"
identity="Developer ID Application: Taku Tsuzuki (VBN3263YRU)"; team="VBN3263YRU"
entitlements="build/entitlements.mac.plist"
dry_run=0; finish_only=0
while [[ $# -gt 0 ]]; do case "$1" in
  --app) app="$2"; shift 2;; --out) out="$2"; shift 2;; --profile) profile="$2"; shift 2;;
  --dry-run) dry_run=1; shift;;   # 署名と検証だけ(pkg 系譜・公証・staple を省く。配布物にはしない)
  --finish-only) finish_only=1; shift;;   # 公証済み・staple 済みの <out> に対して検証と証跡だけをやり直す
  *) echo "usage: release-sign-personal.sh [--app <app>] [--out <dir>] [--profile <notary profile>] [--dry-run]" >&2; exit 64;; esac; done
[[ -d "$app" ]] || { echo "NG: app not found: $app" >&2; exit 1; }
security find-identity -v -p codesigning | grep -q "$identity" || { echo "NG: $identity is not in the Keychain" >&2; exit 1; }
if [[ "$dry_run" == 0 ]]; then
  lineage="$(node scripts/check-ninjamic-pkg-lineage.mjs)"
  [[ "$lineage" == *"distributionAllowed=true"* ]] || { echo "NG: vendor/drivers/NinjaMic.pkg is not the signed distribution package (run materialize-ninjamic-signed-pkg.mjs)" >&2; exit 1; }
  cmp -s "vendor/drivers/NinjaMic.pkg" "$app/Contents/Resources/vendor/drivers/NinjaMic.pkg" || { echo "NG: bundled NinjaMic.pkg differs from vendor/drivers (rebuild the app)" >&2; exit 1; }
fi

if [[ "$finish_only" == 1 ]]; then
  stage="$out/stage"; app="$stage/自動通訳くん.app"
  version="$(plutil -extract CFBundleShortVersionString raw -o - "$app/Contents/Info.plist")"
  dmg="$out/jido-tsuyaku-kun-personal-$version-arm64.dmg"
  submission_id="$(python3 -c "import json;print(json.load(open('$out/notary-submit.json'))['id'])")"
  app_submission_id="$(python3 -c "import json;print(json.load(open('$out/notary-submit-app.json'))['id'])" 2>/dev/null || echo "")"
  pre_sha="$(python3 -c "import json;print(json.load(open('$out/notary-log.json')).get('sha256',''))")"
else
rm -rf "$out"; mkdir -p "$out"
stage="$out/stage"; mkdir -p "$stage"; ditto "$app" "$stage/自動通訳くん.app"; app="$stage/自動通訳くん.app"

sign() { # $1 = path, $2 = entitlements or ""
  if [[ -n "${2:-}" ]]; then codesign --force --sign "$identity" --options runtime --timestamp --entitlements "$2" "$1"
  else codesign --force --sign "$identity" --options runtime --timestamp "$1"; fi
}
is_macho() { local m; m="$(file -b "$1" 2>/dev/null)"; [[ "$m" == *"Mach-O"* ]]; }

# 1. 最内側から: dylib / .node / 単体実行ファイル(vendor/bin, asar unpacked, framework Libraries/Helpers)
while IFS= read -r -d '' f; do
  if [[ -L "$f" ]]; then continue; fi
  case "$f" in
    *.dylib|*.so|*.node) sign "$f" "";;
    */Contents/MacOS/*) : ;;   # bundle の主実行ファイルは bundle 単位で署名する
    *) if is_macho "$f"; then sign "$f" ""; fi;;
  esac
done < <(find "$app/Contents/Frameworks" "$app/Contents/Resources" -type f -print0)
# 2. framework 内の helper 実行ファイル(chrome_crashpad_handler 等)と framework 本体
while IFS= read -r -d '' fw; do
  while IFS= read -r -d '' h; do sign "$h" ""; done < <(find "$fw/Versions/A/Helpers" -type f -perm -u+x -print0 2>/dev/null || true)
  while IFS= read -r -d '' h; do sign "$h" ""; done < <(find "$fw/Versions/A/Resources" -type f -perm -u+x -name 'ShipIt' -print0 2>/dev/null || true)
  sign "$fw" ""
done < <(find "$app/Contents/Frameworks" -maxdepth 1 -name '*.framework' -print0)
# 3. Electron helper app(entitlements は本体と同じ集合: JIT・unsigned memory・library validation 無効・マイク)
while IFS= read -r -d '' helper; do sign "$helper" "$entitlements"; done < <(find "$app/Contents/Frameworks" -maxdepth 1 -name '*.app' -print0)
# 4. 本体
sign "$app" "$entitlements"
codesign --verify --deep --strict --verbose=2 "$app"
details="$(codesign -dvvv "$app" 2>&1)"
[[ "$details" == *"TeamIdentifier=$team"* && "$details" == *"(runtime)"* && "$details" != *"Timestamp=none"* ]] || { echo "NG: app signature policy"; exit 1; }
if [[ "$dry_run" == 1 ]]; then echo "DRY-RUN OK: signed and deep-strict verified: $app"; exit 0; fi

# 5. app 単体を公証して ticket を app に貼る(DMG から取り出した app が offline でも Gatekeeper を通るため)
version="$(plutil -extract CFBundleShortVersionString raw -o - "$app/Contents/Info.plist")"
app_zip="$out/jido-tsuyaku-kun-personal-$version-arm64.app.zip"
ditto -c -k --keepParent "$app" "$app_zip"
xcrun notarytool submit "$app_zip" --keychain-profile "$profile" --wait --output-format json > "$out/notary-submit-app.json"
app_submission_id="$(python3 -c "import json;print(json.load(open('$out/notary-submit-app.json'))['id'])")"
app_status="$(python3 -c "import json;print(json.load(open('$out/notary-submit-app.json'))['status'])")"
xcrun notarytool log "$app_submission_id" --keychain-profile "$profile" > "$out/notary-log-app.json" || true
[[ "$app_status" == "Accepted" ]] || { echo "NG: app notarization $app_status ($app_submission_id); see $out/notary-log-app.json" >&2; exit 1; }
xcrun stapler staple "$app" >/dev/null
xcrun stapler validate "$app" >/dev/null
rm -f "$app_zip"; ditto -c -k --keepParent "$app" "$app_zip"   # staple 済みで zip を作り直す

# 6. DMG(Applications へのリンク付き)→ 署名 → 公証 → staple
ln -sfn /Applications "$stage/Applications"
dmg="$out/jido-tsuyaku-kun-personal-$version-arm64.dmg"
rm -f "$dmg"
hdiutil create -volname "自動通訳くん" -srcfolder "$stage" -ov -format UDZO "$dmg" >/dev/null
codesign --sign "$identity" --timestamp "$dmg"
pre_sha="$(shasum -a 256 "$dmg" | awk '{print $1}')"
xcrun notarytool submit "$dmg" --keychain-profile "$profile" --wait --output-format json > "$out/notary-submit.json"
submission_id="$(python3 -c "import json;print(json.load(open('$out/notary-submit.json'))['id'])")"
status="$(python3 -c "import json;print(json.load(open('$out/notary-submit.json'))['status'])")"
xcrun notarytool log "$submission_id" --keychain-profile "$profile" > "$out/notary-log.json" || true
[[ "$status" == "Accepted" ]] || { echo "NG: notarization $status ($submission_id); see $out/notary-log.json" >&2; exit 1; }
xcrun stapler staple "$dmg" >/dev/null
fi
xcrun stapler validate "$dmg" >/dev/null
# DMG 自体の spctl -t open は macOS 26 で "Insufficient Context" を返すことがあるため情報のみ。
# 利用者が実際に実行するのは DMG から取り出した app なので、mount して app を Gatekeeper で検査する
spctl -a -vv -t open --context context:primary-signing "$dmg" > "$out/spctl-dmg.txt" 2>&1 || true
mount_dir="$(mktemp -d "${TMPDIR:-/tmp}/jido-dmg.XXXXXX")"
hdiutil attach "$dmg" -mountpoint "$mount_dir" -nobrowse -readonly -quiet
mounted_app="$mount_dir/自動通訳くん.app"
codesign --verify --deep --strict "$mounted_app"
xcrun stapler validate "$mounted_app" > "$out/stapler-mounted-app.txt" 2>&1 || { hdiutil detach "$mount_dir" -quiet; cat "$out/stapler-mounted-app.txt" >&2; echo "NG: app inside the DMG has no notarization ticket" >&2; exit 1; }
spctl -a -vv -t exec "$mounted_app" > "$out/spctl-app.txt" 2>&1 || { hdiutil detach "$mount_dir" -quiet; cat "$out/spctl-app.txt" >&2; exit 1; }
[[ "$(cat "$out/spctl-app.txt")" == *"accepted"* && "$(cat "$out/spctl-app.txt")" == *"Notarized Developer ID"* ]] || { hdiutil detach "$mount_dir" -quiet; cat "$out/spctl-app.txt" >&2; echo "NG: Gatekeeper did not accept the app as Notarized Developer ID" >&2; exit 1; }
hdiutil detach "$mount_dir" -quiet
xcrun stapler validate "$app" >/dev/null
dmg_sha="$(shasum -a 256 "$dmg" | awk '{print $1}')"
app_sha="$(shasum -a 256 "$app/Contents/MacOS/自動通訳くん" | awk '{print $1}')"
pkg_sha="$(shasum -a 256 vendor/drivers/NinjaMic.pkg | awk '{print $1}')"
commit="$(git rev-parse HEAD)"; dirty="$(git status --porcelain --untracked-files=no | wc -l | tr -d ' ')"
python3 - "$out" <<PY
import json, platform, subprocess, sys, datetime
out = sys.argv[1]
log = json.load(open(f"{out}/notary-log.json"))
lineage = json.load(open("vendor/drivers/NinjaMic.pkg.build.json"))
evidence = {
  "artifactType": "PersonalReleaseEvidence", "schemaVersion": 1, "edition": "personal", "version": "$version",
  "engineCommitSha": "$commit", "engineDirtyTrackedFiles": int("$dirty"),
  "app": {"mainExecutableSha256": "$app_sha", "entitlements": "$entitlements", "identity": "$identity", "teamId": "$team", "hardenedRuntime": True, "secureTimestamp": True},
  "dmg": {"path": "$dmg", "preStapleSha256": "$pre_sha", "stapledSha256": "$dmg_sha"},
  "ninjaMicPkg": {"sha256": "$pkg_sha", "lineage": lineage},
  "notarization": {"keychainProfile": "$profile", "dmgSubmissionId": "$submission_id", "appSubmissionId": "${app_submission_id:-}", "status": log.get("status"), "uploadDate": log.get("uploadDate"), "issues": log.get("issues")},
  "gatekeeper": {"dmg": open(f"{out}/spctl-dmg.txt").read().strip(), "app": open(f"{out}/spctl-app.txt").read().strip()},
  "host": {"macOS": platform.mac_ver()[0], "xcode": subprocess.run(["xcodebuild", "-version"], capture_output=True, text=True).stdout.strip().replace("\\n", " "), "node": subprocess.run(["node", "--version"], capture_output=True, text=True).stdout.strip()},
  "createdAt": datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z")
}
json.dump(evidence, open(f"{out}/release-evidence.json", "w"), indent=2, ensure_ascii=False)
print(json.dumps({"ok": True, "dmg": "$dmg", "sha256": "$dmg_sha", "submissionId": "$submission_id"}))
PY
