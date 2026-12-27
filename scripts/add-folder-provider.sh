#!/bin/zsh
# Puts the folder of a space (packaging/FolderProvider) into a package that is not signed yet: the extension, and in
# the Info.plist of the app the group the two share, the public key of the realtime service and the type of the file
# that opens a catalogue. scripts/sign-mac-app.sh signs both for that group.
#
#   zsh scripts/add-folder-provider.sh <App.app> <bundle id of the app> <Team ID> <publishable key> \
#     <CFBundleShortVersionString> <CFBundleVersion> <arch>
#
# An app without it is the app it was before there were folders: the launcher finds no group and offers none.
#
# The system and every computer with a folder know it by these names. They are made of the bundle id and the team and
# NEVER change: another name is another folder, and what a person has not sent yet lies in the old one.
#
#   extension   <bundle id>.folder-provider
#   group       <Team ID>.<bundle id>
set -euo pipefail

fail() { print -u2 -- "$1: $2"; exit 1; }

app="${1:?Pass the app}"
bundle_id="${2:?Pass the bundle identifier of the app}"
team="${3:?Pass the Team ID that will sign the app}"
key="${4:?Pass the publishable key of the server}"
short_version="${5:?Pass CFBundleShortVersionString}"
build_number="${6:?Pass CFBundleVersion}"
arch="${7:?Pass the architecture}"

info="$app/Contents/Info.plist"
[[ -f "$info" ]] || fail FOLDER_PROVIDER_INPUT_INVALID "no app at $app"
[[ "$team" =~ '^[A-Z0-9]{10}$' ]] || fail FOLDER_PROVIDER_INPUT_INVALID "SOTY_FOLDER_TEAM_ID is not a Team ID"
[[ "$key" =~ '^[A-Za-z0-9._-]+$' ]] || fail FOLDER_PROVIDER_INPUT_INVALID "the publishable key has other characters"
group="$team.$bundle_id"
type="$bundle_id.catalog"

zsh "${0:A:h}/../packaging/FolderProvider/build.sh" \
  "$app/Contents/PlugIns" "$bundle_id.folder-provider" "$group" "$short_version" "$build_number" "$arch"

for command in \
  "Add :SotyFolderGroup string $group" \
  "Add :SotyFolderKey string $key" \
  "Add :UTExportedTypeDeclarations:0 dict" \
  "Add :UTExportedTypeDeclarations:0:UTTypeIdentifier string $type" \
  "Add :UTExportedTypeDeclarations:0:UTTypeDescription string Soty" \
  "Add :UTExportedTypeDeclarations:0:UTTypeConformsTo array" \
  "Add :UTExportedTypeDeclarations:0:UTTypeConformsTo:0 string public.data" \
  "Add :UTExportedTypeDeclarations:0:UTTypeTagSpecification dict" \
  "Add :UTExportedTypeDeclarations:0:UTTypeTagSpecification:public.filename-extension array" \
  "Add :UTExportedTypeDeclarations:0:UTTypeTagSpecification:public.filename-extension:0 string sotycatalog" \
  "Add :CFBundleDocumentTypes array" \
  "Add :CFBundleDocumentTypes:0 dict" \
  "Add :CFBundleDocumentTypes:0:CFBundleTypeName string Soty" \
  "Add :CFBundleDocumentTypes:0:CFBundleTypeRole string Viewer" \
  "Add :CFBundleDocumentTypes:0:LSHandlerRank string Owner" \
  "Add :CFBundleDocumentTypes:0:LSItemContentTypes array" \
  "Add :CFBundleDocumentTypes:0:LSItemContentTypes:0 string $type"; do
  /usr/libexec/PlistBuddy -c "$command" "$info"
done
plutil -lint "$info"
