#!/bin/zsh
set -euo pipefail
# This is the same launcher and native updater source for ARM and Intel.
source_file=$1; output=$2; target=$3; app=$4; arch=$5
policy="${source_file:h}/NativeUpdateBuildPolicy.generated.swift"
object="${source_file:h}/SparkleDriver.o"
node scripts/stage-native-updates.mjs "$app" "$policy" "$arch"
clang_args=()
swift_args=()
if [[ -n "${SOTY_NATIVE_MODULE_CACHE:-}" ]]; then
  clang_args+=(-fmodules-cache-path="$SOTY_NATIVE_MODULE_CACHE")
  swift_args+=(-module-cache-path "$SOTY_NATIVE_MODULE_CACHE")
fi
clang "${clang_args[@]}" -fobjc-arc -fmodules -target "$target" -F "$app/Contents/Frameworks" \
  -c packaging/NativeUpdates/SparkleDriver.m -o "$object"
cp "$source_file" "${source_file:h}/main.swift"
# Sparkle is weak-linked. Under the ad-hoc identity (beta, dev, legacy pre-048) the
# hardened runtime's library validation refuses a separately signed framework, and a
# strong link would abort the launcher in dyld before Soty starts. Those builds keep the
# updater switched off; a Developer ID build loads it with the app's own Team ID.
# packaging/MenuBar holds the «Обідок» menu-bar icon and the widget panel (WebKit).
# packaging/FolderProvider holds the folder of a space: the core that its extension has too, and the app's side of it.
swiftc -j 1 "${swift_args[@]}" "${source_file:h}/main.swift" packaging/NativeUpdates/*.swift packaging/MenuBar/*.swift \
  packaging/FolderProvider/Core/*.swift packaging/FolderProvider/App/*.swift packaging/FolderProvider/App/Mac/*.swift \
  "$policy" "$object" \
  -import-objc-header packaging/NativeUpdates/SparkleDriver.h \
  -o "$output" -target "$target" -F "$app/Contents/Frameworks" \
  -Xlinker -rpath -Xlinker @executable_path/../Frameworks \
  -framework AppKit -framework FinderSync -framework Security -framework WebKit \
  -framework FileProvider -framework UniformTypeIdentifiers -framework UserNotifications -framework IOKit \
  -Xlinker -weak_framework -Xlinker Sparkle
# What the system itself asks in the name of Soty (access to a folder): its own language decides there.
for language in en uk; do
  mkdir -p "$app/Contents/Resources/$language.lproj"
  cp "packaging/$language.lproj/InfoPlist.strings" "$app/Contents/Resources/$language.lproj/InfoPlist.strings"
done
