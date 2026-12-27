#!/bin/zsh
# The folder of a space is in a signed package whole, or not at all.
#
#   zsh scripts/verify-folder-provider.sh <App.app> <x86_64|arm64> [Team ID the package was to have it for]
set -euo pipefail

fail() { print -u2 -- "$1: $2"; exit 1; }

app="${1:?Pass the app}"
macho="${2:?Pass the Mach-O architecture}"
team="${3:-}"
extension="$app/Contents/PlugIns/SotyFolderProvider.appex"
binary="$extension/Contents/MacOS/SotyFolderProvider"
value() { /usr/libexec/PlistBuddy -c "Print :$2" "$1/Contents/Info.plist" 2>/dev/null; }

group=$(value "$app" SotyFolderGroup) || group=""
if [[ -z "$group" && ! -e "$extension" ]]; then
  [[ -z "$team" ]] || fail FOLDER_PROVIDER_MISSING "the package was to have the folder of a space"
  print "No folder of a space in this package."
  exit 0
fi
[[ -n "$group" && -x "$binary" ]] || fail FOLDER_PROVIDER_PARTIAL "the group and the extension come together"

bundle_id=$(value "$app" CFBundleIdentifier)
[[ "${group%%.*}" =~ '^[A-Z0-9]{10}$' && "${group#*.}" == "$bundle_id" ]] \
  || fail FOLDER_PROVIDER_GROUP "the group is not <Team ID>.$bundle_id"
[[ -z "$team" || "${group%%.*}" == "$team" ]] || fail FOLDER_PROVIDER_GROUP "the group is of another team"
[[ "$(value "$extension" CFBundleIdentifier)" == "$bundle_id.folder-provider" ]] \
  || fail FOLDER_PROVIDER_IDENTIFIER "the extension is not $bundle_id.folder-provider"
[[ "$(value "$extension" NSExtension:NSExtensionFileProviderDocumentGroup)" == "$group" ]] \
  || fail FOLDER_PROVIDER_GROUP "the extension names another group"
[[ "$(value "$extension" NSExtension:NSExtensionPointIdentifier)" == com.apple.fileprovider-nonui ]] \
  || fail FOLDER_PROVIDER_IDENTIFIER "the extension is of another kind"
[[ -z "$(value "$app" SotyFolderGigabyte)" || "$bundle_id" == "$(node "${0:A:h}/environment-meta.mjs" beta bundle-id)" ]] \
  || fail FOLDER_PROVIDER_TRIAL "SotyFolderGigabyte is for a trial of the beta"
[[ -n "$(value "$app" SotyFolderKey)" ]] || fail FOLDER_PROVIDER_PARTIAL "SotyFolderKey is missing"
for field in CFBundleShortVersionString CFBundleVersion; do
  [[ "$(value "$extension" $field)" == "$(value "$app" $field)" ]] \
    || fail FOLDER_PROVIDER_VERSION "$field of the extension and of the app differ"
done
[[ "$(file "$binary")" == *"$macho"* ]] || fail FOLDER_PROVIDER_TARGET "the extension is not built for $macho"
[[ "$(vtool -show-build "$binary")" == *'minos 13.0'* ]] || fail FOLDER_PROVIDER_TARGET "the extension wants a newer macOS"
codesign --verify --strict "$extension" || fail FOLDER_PROVIDER_SIGNATURE "the extension is not signed"
for signed in "$app" "$extension"; do
  [[ "$(codesign -d --entitlements - --xml "$signed" 2>/dev/null)" == *"<string>$group</string>"* ]] \
    || fail FOLDER_PROVIDER_SIGNATURE "${signed:t} is not signed for the group"
done
print "The folder of a space verified: extension, group, version, target and signature."
