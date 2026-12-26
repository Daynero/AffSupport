#!/bin/zsh
set -euo pipefail
# The language of the macOS app: how it is chosen, and that the sandboxed Finder menu hears it.
work="${1:?Pass a directory for the build}"
app=test.soty.language.$$
listener="$work/Listener.app/Contents"
mkdir -p "$listener/MacOS"
swiftc -j 1 -target "$(uname -m)-apple-macos13.0" \
  packaging/MenuBar/{Words,LanguageChoice,FinderMenuLanguage,FolderMenu}.swift \
  packaging/MenuBar/Tests/Language/main.swift -o "$work/language"
"$work/language"

cp "$work/language" "$listener/MacOS/Listener"
plutil -create xml1 "$listener/Info.plist"
plutil -insert CFBundleIdentifier -string "$app.finder-extension" "$listener/Info.plist"
plutil -insert CFBundleExecutable -string Listener "$listener/Info.plist"
plutil -insert CFBundlePackageType -string APPL "$listener/Info.plist"
codesign --force --sign - --entitlements packaging/FinderExtension/FinderExtension.entitlements "$work/Listener.app"
for language in uk en uk; do
  "$work/language" tell "$app" "$language"
  heard=$("$listener/MacOS/Listener" hear "$app")
  [[ "$heard" == "$language" ]] || { echo "FAILED the Finder menu heard «$heard», not «$language»" >&2; exit 1; }
done
echo "the Finder menu hears the app"
