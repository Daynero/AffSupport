#!/bin/zsh
# The signing keychain of one hosted Mac build (.github/workflows/release-macos.yml).
#
#   create   a keychain that exists only for this job, holding the Developer ID
#            identity and the notary's credentials; tells the packagers where it is
#   destroy  deletes it, whatever happened in between
#
# The packagers already know how to use a keychain that is not the login one:
# `SOTY_SIGNING_KEYCHAIN`, `SOTY_SIGNING_IDENTITY` and `SOTY_NOTARY_KEYCHAIN_PROFILE`
# are what the release machine sets too. This script fills them in from the
# environment's secrets and does nothing else.
#
# Nothing secret is printed, passed as an argument where a file will do, or left
# on disk: the certificate and the notary key are written under a private umask,
# imported, and removed before the script returns. The keychain's own password is
# random, is never shown, and dies with the job.
set -euo pipefail
umask 077

fail() { print -u2 -- "$1: $2"; exit 1; }
[[ "${GITHUB_ACTIONS:-}" == true ]] || fail MACOS_CLOUD_KEYCHAIN_OUTSIDE_CI "this prepares a hosted runner and has no business on a release machine"
: "${RUNNER_TEMP:?RUNNER_TEMP is not set}"
keychain="$RUNNER_TEMP/soty-signing.keychain-db"
profile=soty-notary

if [[ "${1:-}" == destroy ]]; then
  security delete-keychain "$keychain" 2>/dev/null || true
  exit 0
fi
[[ "${1:-}" == create ]] || fail MACOS_CLOUD_KEYCHAIN_ACTION_INVALID "create or destroy"

for name in MACOS_CERTIFICATE_P12 MACOS_CERTIFICATE_PASSWORD; do
  [[ -n "${(P)name:-}" ]] || fail MACOS_CLOUD_SECRET_MISSING "$name is not set in the release environment"
done
notary=
if [[ -n "${MACOS_NOTARY_KEY_P8:-}" && -n "${MACOS_NOTARY_KEY_ID:-}" && -n "${MACOS_NOTARY_ISSUER_ID:-}" ]]; then
  notary=api-key
elif [[ -n "${MACOS_NOTARY_APPLE_ID:-}" && -n "${MACOS_NOTARY_TEAM_ID:-}" && -n "${MACOS_NOTARY_PASSWORD:-}" ]]; then
  notary=apple-id
else
  fail MACOS_CLOUD_SECRET_MISSING "the release environment holds no complete set of notary credentials"
fi

work=$(mktemp -d "$RUNNER_TEMP/soty-signing.XXXXXX")
trap 'rm -rf "$work"' EXIT

password=$(openssl rand -hex 24)
security delete-keychain "$keychain" 2>/dev/null || true
security create-keychain -p "$password" "$keychain"
# No auto-lock: a notarization can outlast any timeout worth guessing at.
security set-keychain-settings "$keychain"
security unlock-keychain -p "$password" "$keychain"

print -rn -- "$MACOS_CERTIFICATE_P12" | base64 --decode > "$work/identity.p12" \
  || fail MACOS_CLOUD_CERTIFICATE_INVALID "MACOS_CERTIFICATE_P12 is not base64"
security import "$work/identity.p12" -k "$keychain" -f pkcs12 -P "$MACOS_CERTIFICATE_PASSWORD" \
  -T /usr/bin/codesign -T /usr/bin/security >/dev/null \
  || fail MACOS_CLOUD_CERTIFICATE_INVALID "the certificate could not be imported; check the archive and its password"
rm -f "$work/identity.p12"
# Without this, codesign stops to ask a person for the keychain password.
security set-key-partition-list -S apple-tool:,apple: -s -k "$password" "$keychain" >/dev/null

# The search list is how codesign finds the chain; keep what was there.
existing=(${(f)"$(security list-keychains -d user | sed -e 's/^[[:space:]]*"//' -e 's/"$//')"})
security list-keychains -d user -s "$keychain" "${existing[@]}"

identities() { security find-identity -v -p codesigning "$keychain" | grep -c '"Developer ID Application: ' || true; }
if [[ "$(identities)" == 0 ]]; then
  # A certificate exported on its own does not carry Apple's intermediate, and a
  # runner image is not obliged to. It is public; its signature is what makes it
  # valid, not where it came from.
  curl --fail --silent --show-error --location --max-time 60 \
    --output "$work/DeveloperIDG2CA.cer" https://www.apple.com/certificateauthority/DeveloperIDG2CA.cer \
    && security import "$work/DeveloperIDG2CA.cer" -k "$keychain" >/dev/null 2>&1 || true
fi
[[ "$(identities)" == 1 ]] \
  || fail MACOS_CLOUD_IDENTITY_INVALID "expected exactly one valid Developer ID Application identity, found $(identities)"
identity=$(security find-identity -v -p codesigning "$keychain" \
  | sed -n 's/^.*"\(Developer ID Application: .*\)"$/\1/p' | head -n 1)
[[ -n "$identity" ]] || fail MACOS_CLOUD_IDENTITY_INVALID "the identity has no name"

if [[ "$notary" == api-key ]]; then
  print -rn -- "$MACOS_NOTARY_KEY_P8" | base64 --decode > "$work/notary.p8" \
    || fail MACOS_CLOUD_NOTARY_INVALID "MACOS_NOTARY_KEY_P8 is not base64"
  xcrun notarytool store-credentials "$profile" --keychain "$keychain" \
    --key "$work/notary.p8" --key-id "$MACOS_NOTARY_KEY_ID" --issuer "$MACOS_NOTARY_ISSUER_ID" >/dev/null 2>&1 \
    || fail MACOS_CLOUD_NOTARY_INVALID "Apple did not accept the notary API key"
  rm -f "$work/notary.p8"
else
  xcrun notarytool store-credentials "$profile" --keychain "$keychain" \
    --apple-id "$MACOS_NOTARY_APPLE_ID" --team-id "$MACOS_NOTARY_TEAM_ID" --password "$MACOS_NOTARY_PASSWORD" >/dev/null 2>&1 \
    || fail MACOS_CLOUD_NOTARY_INVALID "Apple did not accept the notary Apple ID credentials"
fi

{
  print -r -- "SOTY_SIGNING_KEYCHAIN=$keychain"
  print -r -- "SOTY_SIGNING_IDENTITY=$identity"
  print -r -- "SOTY_NOTARY_KEYCHAIN_PROFILE=$profile"
  print -r -- "SOTY_MACOS_TRUST_POLICY=developer-id"
} >> "${GITHUB_ENV:?GITHUB_ENV is not set}"
print -- "signing keychain ready: one Developer ID Application identity, notary credentials ($notary) accepted"
