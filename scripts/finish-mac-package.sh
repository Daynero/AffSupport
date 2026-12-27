#!/bin/zsh
# Finishes a Mac package the hosted build began: takes the app GitHub built,
# vouches for it as the release machine, and leaves the archive that ships.
#
#   zsh scripts/finish-mac-package.sh <built archive> <built signing.json> --arch=<arch>
#
# The hosted build (.github/workflows/release-macos.yml) compiles and assembles
# the app and signs it ad-hoc, so it is whole and its bytes can be named; it is
# given no secret. Everything that needs one happens here, where the Developer
# ID and the notary's credentials already are:
#
#   1. The archive is unpacked, and the app is held to the build's own account
#      of it: every file the build signed is here with the digest it left
#      (scripts/chain-macos-signing.mjs). An app that is not the one that was
#      built is refused before anything is signed.
#   2. With a Developer ID, the signing chain signs over it -- inside-out,
#      hardened runtime, timestamp -- has Apple notarize it and staples the
#      ticket (scripts/sign-mac-app.sh, the chain a local build uses). The two
#      signings are joined into one summary, from the pinned upstream bytes to
#      the shipped ones.
#   3. The signed app is archived, and the digest is written last.
#
# Under the owner's explicit `SOTY_MACOS_TRUST_POLICY=adhoc-pre-048` nothing is
# signed again: the hosted build's ad-hoc signature is the one such a release
# ships, and its archive is kept byte for byte.
#
# The disk image is scripts/package-dmg.sh, as for a local build: it reads the
# app this leaves.
#
# The app is gone over many times here -- unpacked, measured, signed file by
# file, verified, archived twice -- and a release checkout lies on a disk that
# spins. The runner therefore names a directory on the internal disk for it
# (SOTY_MAC_WORK_DIR, scripts/lib/release/mac-scratch.mjs). Only the app lies
# there: the archive, its digest and the signing summary are written to the
# release folder, as they are without it.
#
# Environment: what scripts/sign-mac-app.sh reads (SOTY_SIGNING_IDENTITY,
# SOTY_SIGNING_KEYCHAIN, SOTY_NOTARY_KEYCHAIN_PROFILE, SOTY_NOTARY_TIMEOUT),
# SOTY_MACOS_TRUST_POLICY, SOTY_NATIVE_UPDATES and SOTY_MAC_WORK_DIR.
set -euo pipefail

fail() { print -u2 -- "$1${2:+: $2}"; exit 1; }

built=${1:-}; built_summary=${2:-}
[[ -n "$built" && -n "$built_summary" ]] || fail FINISH_INPUT_INVALID "expected <built archive> <built signing.json> --arch=<arch>"
shift 2
# Validate before any admission, cleanup or signing.
arch=$(node scripts/lib/macos-target.mjs arch production "$@")
target_root=$(node scripts/lib/macos-target.mjs root production "$@")
source "$PWD/scripts/release-admission.zsh"
release_require_admission
[[ -f "$built" ]] || fail FINISH_INPUT_INVALID "no built archive at $built"
[[ -f "$built_summary" ]] || fail FINISH_INPUT_INVALID "no signing summary at $built_summary"
built=${built:A}; built_summary=${built_summary:A}

root="$target_root"; work="${SOTY_MAC_WORK_DIR:-$root}"; app="$work/Soty.app"
dmg_name=$(node scripts/release-meta.mjs "$([[ "$arch" == x64 ]] && print intel-artifact-name || print artifact-name)")
archive="$root/${dmg_name%.dmg}.zip"
[[ "${built:t}" == "${archive:t}" ]] || fail FINISH_INPUT_INVALID "expected the hosted build's ${archive:t}, was given ${built:t}"
[[ "$built" != "${archive:A}" ]] || fail FINISH_INPUT_INVALID "the built archive must not be where the finished one goes"

identity="${SOTY_SIGNING_IDENTITY:--}"
if [[ "$identity" == "-" && "${SOTY_MACOS_TRUST_POLICY:-}" != adhoc-pre-048 ]]; then
  fail SIGN_IDENTITY_REQUIRED "set SOTY_SIGNING_IDENTITY to the Developer ID Application identity, or explicitly SOTY_MACOS_TRUST_POLICY=adhoc-pre-048 to ship the hosted build's ad-hoc signature as before 048"
fi
[[ ! -e "$archive" ]] || { print -u2 "$archive already exists. Published build identities are immutable; bump PRODUCT_VERSION and BUILD_NUMBER."; exit 1; }

mkdir -p "$root" "$work"
rm -rf "$app"
# An app lying in the release folder is then not this release's, and
# package-dmg.sh must not come upon it if a later attempt works there.
[[ "$work" == "$root" ]] || rm -rf "$root/Soty.app"
ditto -x -k "$built" "$work"
[[ -d "$app" ]] || fail FINISH_INPUT_INVALID "${built:t} holds no Soty.app"
node scripts/verify-macos-payload.mjs "$app" --arch="$arch"
node scripts/chain-macos-signing.mjs check "$built_summary" "$app" >&2

# The updater switch is compiled into Info.plist by the build, which was told the
# policy of this release. What it says is read back rather than believed: an app
# whose updater is on is never shipped by a release that switched it off, nor the
# other way round.
wanted=true
[[ "${SOTY_NATIVE_UPDATES:-}" == disabled || "$identity" == "-" ]] && wanted=false
compiled=$(/usr/libexec/PlistBuddy -c 'Print :SotyNativeUpdatesEnabled' "$app/Contents/Info.plist" 2>/dev/null || print missing)
[[ "$compiled" == "$wanted" ]] \
  || fail FINISH_UPDATER_MISMATCH "the built app has SotyNativeUpdatesEnabled=$compiled, this release needs $wanted"

# The folder of a space is compiled in the same way: the build was told the team its group is named after, or it was
# not. An ad-hoc signature has no team, so such a release ships no folder.
wanted_group=""
if [[ "$identity" != "-" && -n "${SOTY_FOLDER_TEAM_ID:-}" ]]; then
  wanted_group="$SOTY_FOLDER_TEAM_ID.$(node scripts/environment-meta.mjs production bundle-id)"
fi
compiled_group=$(/usr/libexec/PlistBuddy -c 'Print :SotyFolderGroup' "$app/Contents/Info.plist" 2>/dev/null) || compiled_group=""
[[ "$compiled_group" == "$wanted_group" ]] \
  || fail FINISH_FOLDER_MISMATCH "SOTY_FOLDER_TEAM_ID was not the same for the hosted build and for this release, or the release is ad-hoc"

if [[ "$identity" == "-" ]]; then
  # The signature the build left must still be whole; nothing here replaces it.
  codesign --verify --deep --strict "$app" 2>/dev/null || fail SIGN_VERIFY_FAILED "$app: the hosted build's signature does not verify"
  cp "$built_summary" "$root/signing.json"
  # The same bytes under the name that ships: a clone where the disk makes one
  # (APFS), a copy where it does not.
  cp -c "$built" "$archive"
else
  finished="$work/signing.finished.json"
  rm -f "$finished" "$root/signing.json"
  # Announces its own parts (`SOTY_SUBSTEP notarize-app ...`) on stderr.
  zsh scripts/sign-mac-app.sh "$app" > "$finished"
  print -u2 -- "SOTY_SUBSTEP archive-app mac medium"
  node scripts/chain-macos-signing.mjs merge "$built_summary" "$finished" > "$root/signing.json.partial"
  mv "$root/signing.json.partial" "$root/signing.json"
  rm -f "$finished"
  ditto -c -k --keepParent "$app" "$archive"
fi
(cd "$root"; shasum -a 256 "${archive:t}" > "${archive:t}.sha256")
