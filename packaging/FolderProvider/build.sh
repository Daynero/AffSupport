#!/bin/zsh
# Builds the extension, unsigned: the release signs it together with the app around it, with the entitlements that
# lie beside it here. Their group has to be the one named below.
set -euo pipefail

plugins="${1:?Pass the folder for the extension: Contents/PlugIns of the app}"
bundle_identifier="${2:?Pass the bundle identifier of the extension}"
group="${3:?Pass the group that the app and the extension share}"
short_version="${4:?Pass CFBundleShortVersionString}"
build_number="${5:?Pass CFBundleVersion}"
arch="${6:-arm64}"

source="${0:A:h}"
swift_target=$(node "$source/../../scripts/lib/macos-target.mjs" swift production --arch="$arch")
contents="$plugins/SotyFolderProvider.appex/Contents"
mkdir -p "$contents/MacOS" "$contents/Resources"

xcrun swiftc "$source"/../MenuBar/Words.swift "$source"/Core/*.swift "$source"/Extension/*.swift \
  -o "$contents/MacOS/SotyFolderProvider" \
  -O -swift-version 5 \
  -target "$swift_target" \
  -module-name SotyFolderProvider \
  -parse-as-library \
  -application-extension \
  -Xlinker -e \
  -Xlinker _NSExtensionMain \
  -framework FileProvider \
  -framework UniformTypeIdentifiers

# The lines of the menu and the badges are named after the extension, so its name is in many places.
sed -e "s/local\.video\.compressor\.test\.folder-provider/$bundle_identifier/g" \
  -e "s/local\.video\.compressor\.test\.folders/$group/g" \
  "$source/Extension/Info.plist" >"$contents/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString $short_version" "$contents/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleVersion $build_number" "$contents/Info.plist"

for language in en uk; do
  mkdir -p "$contents/Resources/$language.lproj"
  # The system looks for the texts of the windows and of the menu in one table or in the other.
  for table in Localizable InfoPlist; do
    cp "$source/Extension/$language.lproj/Localizable.strings" "$contents/Resources/$language.lproj/$table.strings"
  done
done
plutil -lint "$contents/Info.plist" "$contents"/Resources/*/*.strings
