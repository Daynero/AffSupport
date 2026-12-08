#!/bin/zsh
# Finishes hosted fixture builds on the release machine.
#
# A hosted Mac builds the five fixture apps of a qualification ad hoc
# (.github/workflows/qualify-fixture-builds.yml): it has no Developer ID and no
# updater key, and is never given either. This is the other half, where the keys
# are: sign each app with the Developer ID through the same chain production
# uses, notarize and staple it, archive it, and write its update descriptor with
# the beta updater key. Then make the forged candidate from B and pre-sign what
# the hosted scenario runs will need (manifests, entitlements).
#
# Usage: zsh scripts/qualify/finish-fixtures.sh <downloaded artifacts> <qualification root>
#   <downloaded artifacts>/fixture-<arch>-<role>/  the hosted build's zip and signing.json
#   <qualification root>/builds/<arch>/<role>/     the finished archive and its descriptor
#
# Light on the machine: the compiling was done elsewhere. Notarization is Apple's
# time, not this Mac's.
set -euo pipefail
fail() { print -u2 -- "$1${2:+: $2}"; exit 1; }
incoming=${1:-}; root=${2:-}
[[ -d "$incoming" && -n "$root" ]] || fail FIXTURE_FINISH_INPUT_INVALID "expected <downloaded artifacts> <qualification root>"
incoming=${incoming:A}; mkdir -p "$root"; root=${root:A}

# The release machine's signing settings, as every local package reads them.
signing_env="$HOME/Library/Application Support/Soty/signing/release-signing.env"
[[ -n "${SOTY_SIGNING_IDENTITY:-}" || ! -f "$signing_env" ]] || source "$signing_env"
[[ -n "${SOTY_SIGNING_IDENTITY:-}" && "$SOTY_SIGNING_IDENTITY" != "-" ]] \
  || fail SIGN_IDENTITY_REQUIRED "a fixture is only a fixture when the Developer ID signs it"
export SOTY_UPDATE_FIXTURE_ORIGIN=${SOTY_UPDATE_FIXTURE_ORIGIN:-http://127.0.0.1:43141}

for spec in "arm64 A" "arm64 B" "arm64 C" "x64 A" "x64 B"; do
  set -- ${=spec}; arch=$1; role=$2
  from="$incoming/fixture-$arch-$role"
  out="$root/builds/$arch/$role"
  if [[ -n "$(print -l "$out"/*.zip.native-update.json(N))" ]]; then print "have $arch $role"; continue; fi
  built=( "$from"/Soty-Beta-*-macOS-$arch.zip(N) )
  (( ${#built} == 1 )) || fail FIXTURE_FINISH_INPUT_INVALID "expected one archive in $from"
  [[ -f "$from/signing.json" ]] || fail FIXTURE_FINISH_INPUT_INVALID "no signing summary in $from"
  work=$(mktemp -d "$root/.finish-$arch-$role-XXXXXX")
  ditto -x -k "${built[1]}" "$work"
  app="$work/Soty Beta.app"
  [[ -d "$app" ]] || fail FIXTURE_FINISH_INPUT_INVALID "${built[1]:t} holds no Soty Beta.app"
  node scripts/verify-macos-payload.mjs "$app" --arch="$arch" > /dev/null
  # The app must be the one the hosted job signed, and a loopback beta fixture -- nothing else
  # is ever given the Developer ID here.
  node scripts/chain-macos-signing.mjs check "$from/signing.json" "$app" >&2
  plist="$app/Contents/Info.plist"
  [[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$plist")" == com.wishly.beta ]] \
    || fail FIXTURE_FINISH_NOT_A_FIXTURE "$arch $role is not a beta build"
  [[ "$(/usr/libexec/PlistBuddy -c 'Print :SotyUpdateFixtureOrigin' "$plist")" == "$SOTY_UPDATE_FIXTURE_ORIGIN" ]] \
    || fail FIXTURE_FINISH_NOT_A_FIXTURE "$arch $role does not take its updates from the loopback fixture"
  [[ "$(/usr/libexec/PlistBuddy -c 'Print :SotyNativeUpdatesEnabled' "$plist")" == true ]] \
    || fail FIXTURE_FINISH_NOT_A_FIXTURE "$arch $role has its updater switched off"
  mkdir -p "$out"
  zsh scripts/sign-mac-app.sh "$app" > "$out/signing.finished.json"
  node scripts/chain-macos-signing.mjs merge "$from/signing.json" "$out/signing.finished.json" > "$out/signing.json"
  rm -f "$out/signing.finished.json"
  archive="$out/${built[1]:t}"
  ditto -c -k --keepParent "$app" "$archive"
  (cd "$out"; shasum -a 256 "${archive:t}" > "${archive:t}.sha256")
  node scripts/sign-native-update.mjs "$archive" "$app" "macos-$arch" beta
  rm -rf "$work"
  print "finished $arch $role ${archive:t}"
done

node scripts/qualify/forge.mjs --root="$root"
node scripts/qualify/presign.mjs --root="$root" ${SOTY_BETA_ENTITLEMENT_KEY:+--entitlement-key="$SOTY_BETA_ENTITLEMENT_KEY"}
print "fixtures ready in $root/builds"
