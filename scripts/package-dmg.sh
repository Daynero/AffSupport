#!/bin/zsh
set -euo pipefail
# Validate before any builds, admission, cleanup or listener changes.
arch=$(node scripts/lib/macos-target.mjs arch production "$@")
macho=$(node scripts/lib/macos-target.mjs macho production "$@")
swift_target=$(node scripts/lib/macos-target.mjs swift production "$@")
target_root=$(node scripts/lib/macos-target.mjs root production "$@")
source "$PWD/scripts/release-admission.zsh"
release_require_admission
# The app is read where the runner had it signed -- on the internal disk, when
# that has room (SOTY_MAC_WORK_DIR, scripts/lib/release/mac-scratch.mjs) -- and
# is staged beside it. The image (`$dmg`) is made there as well when the runner
# found room for it too (SOTY_MAC_IMAGE_DIR), and is brought to the release
# folder (`$shipped`) when it is finished; otherwise it is made where it ships.
root="$target_root"; work="${SOTY_MAC_WORK_DIR:-$root}"; app="$work/Soty.app"; dmg_name=$(node scripts/release-meta.mjs "$([[ "$arch" == x64 ]] && print intel-artifact-name || print artifact-name)"); shipped="$root/$dmg_name"; dmg="${SOTY_MAC_IMAGE_DIR:-$root}/$dmg_name"
[[ -d "$app" ]] || { print -u2 "Build the app first with npm run package:mac"; exit 1; }
[[ ! -e "$shipped" ]] || { print -u2 "$shipped already exists. Published build identities are immutable; bump PRODUCT_VERSION and BUILD_NUMBER."; exit 1; }
volume_name="Soty"; [[ "$arch" == x64 ]] && volume_name="Soty-x64"
stage="$work/dmg-stage"; rw="$root/Soty-rw.dmg"
# The window the image opens with -- the app on the left, Applications on the
# right, the picture behind them -- is what Finder keeps in the volume's
# .DS_Store. Having Finder write it means mounting the image and waiting on an
# AppleEvent, and on a loaded machine Finder answered after two minutes or not
# at all, in a step nobody is watching. What it writes does not depend on the
# app, so it was recorded once for each volume name (scripts/dmg-window.sh) and
# is copied in: Finder is not asked, and this script attaches nothing. (hdiutil
# fills a working copy of the image that it mounts itself, hidden from Finder's
# windows, and takes away again.) Finder still lays the window out when there is
# no recording for this volume, when window.applescript was changed after the
# recording was made, or when SOTY_DMG_WINDOW=finder says so.
window="packaging/macos/dmg-window"
recorded=0
# dmg-window.sh names the recording to copy, or says why there is none to use.
if recording=$(zsh scripts/dmg-window.sh recording "$volume_name"); then
  recorded=1
else
  print -u2 "package-dmg: Finder will lay the window out"
fi
# Laid out by Finder, the image is mounted meanwhile, and a script that stops
# there -- Finder did not answer, a signal, a full disk -- used to leave it
# mounted: the next
# attempt then found "the volume is already mounted", and so did every retry
# after it, until somebody ejected the disk by hand. So the scratch image is
# never left attached, however this script ends, and one that a killed attempt
# did leave is released before the check below. It is known by what backs it,
# the scratch file at this target's own path; a Soty disk the owner has open is
# backed by something else and is still theirs to eject.
device=""
attached_scratch() {
  hdiutil info 2>/dev/null | awk -v image="${rw:A}" '
    /^image-path/ { path = $0; sub(/^image-path[[:space:]]*:[[:space:]]*/, "", path); mine = (path == image); next }
    mine && !found && /^\/dev\/disk[0-9]+/ { print $1; found = 1 }
  '
}
release_scratch() {
  local held=${device:-$(attached_scratch)}
  [[ -n "$held" ]] || return 0
  device=""
  # Asked nicely first; an image nobody will read again may then be torn off.
  hdiutil detach -quiet "$held" 2>/dev/null && return 0
  sleep 2
  hdiutil detach -force -quiet "$held" 2>/dev/null || print -u2 "package-dmg: could not detach the scratch image at $held"
}
trap release_scratch EXIT
trap 'exit 130' INT TERM HUP
if [[ -n "$(attached_scratch)" ]]; then
  print -u2 "package-dmg: releasing the scratch image an earlier attempt left mounted"
  release_scratch
fi
# Only Finder needs the volume under its own name. hdiutil's working copy takes
# another mount point when that one is taken, so an image is made from a folder
# beside a mounted Soty disk as well as without one.
if (( ! recorded )) && [[ -e "/Volumes/$volume_name" ]]; then
  print -u2 "The target DMG volume is already mounted. Eject it before packaging."; exit 1
fi
# Said as it goes, so the log's own clock stands beside each part: on a hosted
# Intel Mac this script took five and a half minutes and nothing said where.
phase() { print -u2 "package-dmg: $1"; }
node scripts/verify-macos-payload.mjs "$app" --arch="$arch"
phase "staging the app"
rm -rf "$stage"; rm -f "$rw" "$shipped.partial"; mkdir -p "$stage/.background"
[[ "$dmg" == "$shipped" ]] || rm -f "$dmg"
# A clone where the disk makes one (APFS): the stage then costs no second copy
# of the app, in time or in room. Elsewhere cp copies, as it did.
cp -cR "$app" "$stage/"; ln -s /Applications "$stage/Applications"
phase "drawing the background"
swiftc packaging/DmgBackground.swift -o "$root/DmgBackground" -framework AppKit; "$root/DmgBackground" "$stage/.background/background.png" "$PWD/apps/web/public/soty-header-logo-light.svg"
# A hosted Mac scans a volume the moment it appears, and for a few seconds hdiutil is
# told the disk is busy. Being told so says nothing about the image: ask again, a
# little later each time, and only then call it a failure. hdiutil is silent here
# (-quiet), so the last refusal is named for whoever reads the log.
hdiutil_patiently() {
  local attempt
  for attempt in {1..6}; do
    hdiutil "$@" && return 0
    (( attempt == 6 )) || sleep $(( attempt * 2 ))
  done
  print -u2 "DMG_HDIUTIL_FAILED: hdiutil $1 did not succeed in 6 attempts"
  return 1
}
if (( recorded )); then
  phase "imaging with the recorded window"
  cp "$recording" "$stage/.DS_Store"
  hdiutil_patiently create -quiet -ov -srcfolder "$stage" -volname "$volume_name" -fs HFS+ -format UDZO -imagekey zlib-level=9 "$dmg"
else
  phase "creating the writable image"
  hdiutil_patiently create -quiet -ov -srcfolder "$stage" -volname "$volume_name" -fs HFS+ -format UDRW "$rw"
  device=$(hdiutil attach -readwrite -noverify -noautoopen "$rw" | awk '/Apple_HFS/{print $1; exit}')
  mount="/Volumes/$volume_name"
  # Disk Arbitration reports the device before Finder has registered the mounted
  # volume. Wait for the mount point so the Finder layout script cannot race it.
  for _ in {1..40}; do
    [[ -d "$mount" ]] && break
    sleep 0.25
  done
  [[ -d "$mount" ]] || { print -u2 "DMG volume did not mount at $mount"; exit 1; }
  phase "mounted; waiting for Finder to see the disk"
  # Finder registers the volume later still; the layout script fails with -1728 if it asks
  # first. Wait until Finder itself can see the disk.
  for _ in {1..60}; do
    osascript -e "tell application \"Finder\" to exists disk \"$volume_name\"" 2>/dev/null | grep -q true && break
    sleep 0.5
  done
  # Finder answers each of these within two minutes or the event times out (-1712),
  # which on a loaded machine it sometimes does for a window it has not drawn yet.
  # Nothing here is lost by saying it again: the same window, the same places.
  lay_out() { osascript "$window/window.applescript" "$volume_name"; }
  phase "laying out the window"
  laid_out=0
  for attempt in 1 2 3; do
    if lay_out; then laid_out=1; break; fi
    phase "Finder did not lay the window out (attempt $attempt of 3)"
    (( attempt == 3 )) || sleep $(( attempt * 10 ))
  done
  (( laid_out )) || { print -u2 "DMG_LAYOUT_FAILED: Finder did not lay out the disk window in 3 attempts"; exit 1; }
  phase "detaching and compressing"
  sync; hdiutil_patiently detach -quiet "$device"; device=""
  hdiutil convert -quiet "$rw" -format UDZO -imagekey zlib-level=9 -o "$dmg"
fi
rm -rf "$stage"; rm -f "$rw"
# 048 FR-004 (T011): with a Developer ID the image is signed, notarized and stapled on
# its own, after the app inside it was; ad-hoc needs the owner's explicit pre-048 policy
# and leaves the image unsigned, as every release up to 1.4.x shipped. The digest is
# taken last, because stapling rewrites the image.
identity="${SOTY_SIGNING_IDENTITY:--}"
if [[ "$identity" == "-" ]]; then
  [[ "${SOTY_MACOS_TRUST_POLICY:-}" == adhoc-pre-048 || "${SOTY_SKIP_NOTARIZATION:-}" == 1 ]] \
    || { print -u2 "SIGN_IDENTITY_REQUIRED: set SOTY_SIGNING_IDENTITY to the Developer ID Application identity, or explicitly SOTY_MACOS_TRUST_POLICY=adhoc-pre-048 to ship the image unsigned as before 048"; exit 1; }
else
  keychain_args=(); [[ -n "${SOTY_SIGNING_KEYCHAIN:-}" ]] && keychain_args=(--keychain "$SOTY_SIGNING_KEYCHAIN")
  codesign --force --timestamp "${keychain_args[@]}" --sign "$identity" "$dmg" || { print -u2 "SIGN_FAILED: $dmg"; exit 1; }
  if [[ "${SOTY_SKIP_NOTARIZATION:-}" != 1 ]]; then
    [[ -n "${SOTY_NOTARY_KEYCHAIN_PROFILE:-}" ]] || { print -u2 "NOTARY_PROFILE_REQUIRED: set SOTY_NOTARY_KEYCHAIN_PROFILE (xcrun notarytool store-credentials) or SOTY_SKIP_NOTARIZATION=1"; exit 1; }
    # The app inside carries its own ticket from scripts/sign-mac-app.sh: the image's
    # ticket covers the download, the app's covers the first offline launch after the drag.
    xcrun stapler validate "$app" >/dev/null 2>&1 || { print -u2 "STAPLE_FAILED: $app has no stapled ticket; sign it through scripts/sign-mac-app.sh first"; exit 1; }
    notary_args=(--keychain-profile "$SOTY_NOTARY_KEYCHAIN_PROFILE" --wait --timeout "${SOTY_NOTARY_TIMEOUT:-30m}")
    log_args=(--keychain-profile "$SOTY_NOTARY_KEYCHAIN_PROFILE")
    if [[ -n "${SOTY_SIGNING_KEYCHAIN:-}" ]]; then notary_args+=(--keychain "$SOTY_SIGNING_KEYCHAIN"); log_args+=(--keychain "$SOTY_SIGNING_KEYCHAIN"); fi
    # For whoever times the release (step-adapter.mjs `substep`): from here this
    # Mac only waits for Apple.
    print -u2 -- "SOTY_SUBSTEP notarize-dmg cloud low"
    submission=$(xcrun notarytool submit "$dmg" "${notary_args[@]}" 2>&1) || { print -u2 -- "$submission"; print -u2 "NOTARIZE_FAILED: $dmg submission did not complete"; exit 1; }
    if ! print -r -- "$submission" | grep -Eq '^\s*status: Accepted\s*$'; then
      print -u2 -- "$submission"
      submission_id=$(print -r -- "$submission" | awk '/^[[:space:]]*id:/{print $2; exit}')
      [[ -z "$submission_id" ]] || xcrun notarytool log "$submission_id" "${log_args[@]}" >&2 || true
      print -u2 "NOTARIZE_FAILED: $dmg status is not Accepted"; exit 1
    fi
    print -u2 -- "SOTY_SUBSTEP seal-dmg mac low"
    xcrun stapler staple "$dmg" >/dev/null 2>&1 || { print -u2 "STAPLE_FAILED: $dmg"; exit 1; }
    xcrun stapler validate "$dmg" >/dev/null 2>&1 || { print -u2 "STAPLE_FAILED: validate $dmg"; exit 1; }
    spctl --assess --type open --context context:primary-signature --verbose=2 "$dmg" 2>/dev/null || { print -u2 "GATEKEEPER_REJECTED: $dmg"; exit 1; }
  fi
fi
# Made beside the app, the image is brought to the release folder now that
# nothing will change it again. It is copied under another name, held to the
# digest of the one that was made, and only then given the name a release reads:
# an image half copied is never found under it. The digest written is the one
# read back from the release folder.
if [[ "$dmg" != "$shipped" ]]; then
  phase "bringing the image to the release folder"
  cp "$dmg" "$shipped.partial"
  made=$(shasum -a 256 < "$dmg"); brought=$(shasum -a 256 < "$shipped.partial")
  [[ -n "${made%% *}" && "$made" == "$brought" ]] || { rm -f "$shipped.partial"; print -u2 "DMG_COPY_FAILED: the image in the release folder is not the image that was made"; exit 1; }
  mv -f "$shipped.partial" "$shipped"; rm -f "$dmg"
  print -r -- "${brought%% *}  ${shipped:t}" > "$shipped.sha256"
else
  (cd "$root"; shasum -a 256 "${shipped:t}" > "${shipped:t}.sha256")
fi
