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
# Usage: zsh scripts/qualify/finish-fixtures.sh <downloaded artifacts> <qualification root> [<.env.beta>] [<signing source>]
#   <downloaded artifacts>/fixture-<arch>-<role>/  the hosted build's zip and signing.json
#   <qualification root>/builds/<arch>/<role>/     the finished archive and its descriptor
#   <.env.beta>                                    this machine's beta profile (default ./.env.beta)
#   <signing source>                               where the signer, its profiles and the updater
#                                                  pins are read (default: this checkout)
#
# The fixtures were built from one commit. The checkout this runs from need not be that
# commit -- a release's runner works from wherever it was started -- so the three things
# that decide how an app is signed can be given as that commit holds them:
# scripts/sign-mac-app.sh, packaging/ and config/native-updates.json. Everything else
# here is the qualification's tooling and comes from this checkout.
#
# Light on the machine: the compiling was done elsewhere. Notarization is Apple's
# time, not this Mac's.
set -euo pipefail
fail() { print -u2 -- "$1${2:+: $2}"; exit 1; }
# Signing five apps is a heavy boundary like any packaging: inside a release run it asks
# the runner first; outside one this does nothing (scripts/release-admission.zsh).
source "$PWD/scripts/release-admission.zsh"
release_require_admission
incoming=${1:-}; root=${2:-}; beta_env=${3:-.env.beta}; signing=${4:-$PWD}
[[ -d "$incoming" && -n "$root" ]] || fail FIXTURE_FINISH_INPUT_INVALID "expected <downloaded artifacts> <qualification root>"
incoming=${incoming:A}; mkdir -p "$root"; root=${root:A}; repo=${PWD:A}; signing=${signing:A}
for needed in scripts/sign-mac-app.sh packaging/macos/entitlements config/native-updates.json; do
  [[ -e "$signing/$needed" ]] || fail FIXTURE_FINISH_INPUT_INVALID "the signing source $signing holds no $needed"
done
# The entitlements the scenarios present are signed here, with this machine's beta key. A
# fixture built to trust another key would refuse every one of them an hour later.
[[ -f "$beta_env" ]] || fail FIXTURE_FINISH_INPUT_INVALID "no beta profile at $beta_env"
entitlement_key=$(grep -E '^AGENT_ENTITLEMENT_PUBLIC_KEY=' "$beta_env" | head -1 | cut -d= -f2-)
[[ -n "$entitlement_key" ]] || fail FIXTURE_FINISH_INPUT_INVALID "AGENT_ENTITLEMENT_PUBLIC_KEY is empty in $beta_env"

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
  # What an attempt that ended early left behind for this fixture.
  for stale in "$root"/.finish-$arch-$role-*(N/); do rm -rf -- "$stale"; done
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
  # Read whole, never piped into grep -q: grep leaves at the first match, strings is then
  # killed by SIGPIPE, and under pipefail a key that is there reads as a foreign one (1.8.2, x64 A).
  agent_strings=$(/usr/bin/strings -a "$app/Contents/MacOS/SotyBetaAgent")
  [[ "$agent_strings" == *"$entitlement_key"* ]] \
    || fail FIXTURE_FINISH_FOREIGN_ENTITLEMENT_KEY "$arch $role does not trust this machine's beta entitlement key"
  mkdir -p "$out"
  zsh "$signing/scripts/sign-mac-app.sh" "$app" > "$out/signing.finished.json"
  node scripts/chain-macos-signing.mjs merge "$from/signing.json" "$out/signing.finished.json" > "$out/signing.json"
  rm -f "$out/signing.finished.json"
  # The sealing below reads the summary beside the app it seals, where every packager lays
  # it. Only the app goes into the archive.
  cp "$out/signing.json" "$work/signing.json"
  archive="$out/${built[1]:t}"
  ditto -c -k --keepParent "$app" "$archive"
  (cd "$out"; shasum -a 256 "${archive:t}" > "${archive:t}.sha256")
  # From the signing source: the tool reads the updater pins beside where it stands.
  (cd "$signing"; node "$repo/scripts/sign-native-update.mjs" "$archive" "$app" "macos-$arch" beta)
  rm -rf "$work"
  print "finished $arch $role ${archive:t}"
done

node scripts/qualify/forge.mjs --root="$root"
# The private half lives beside the profile it belongs to, on this machine only.
entitlement_private=${SOTY_BETA_ENTITLEMENT_KEY:-${beta_env:A:h}/config/keys/beta-agent-entitlement.private.pem}
[[ -f "$entitlement_private" ]] || fail FIXTURE_FINISH_INPUT_INVALID "no beta entitlement key at $entitlement_private"
node scripts/qualify/presign.mjs --root="$root" --entitlement-key="$entitlement_private"
print "fixtures ready in $root/builds"
