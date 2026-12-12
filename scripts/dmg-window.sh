#!/bin/zsh
# The window of the Soty disk image, recorded so that making an image needs no
# Finder.
#
#   zsh scripts/dmg-window.sh record                  make the recordings again
#   zsh scripts/dmg-window.sh check [--shots=<dir>]   hold them to Finder on this Mac
#   zsh scripts/dmg-window.sh recording <volume>      name the one to copy, if it can be used
#
# A disk image opens with a window: the app on the left, Applications on the
# right, a picture behind them. Finder keeps that in the volume's .DS_Store, and
# the one way to have it written is to mount the image and ask Finder -- an
# AppleEvent to an application that answers when it can. On a loaded machine it
# answered after two minutes or not at all, in a step nobody is watching.
#
# What Finder writes does not depend on the app inside: it names the two items,
# the volume and the picture's path. So it is written once for each volume name
# and kept in packaging/macos/dmg-window/<volume>.dsstore, and
# scripts/package-dmg.sh copies it into the image without asking Finder for
# anything.
#
# `recording` is how package-dmg.sh asks for it: the path of the recording for
# that volume name, or exit 1 and the reason there is none to use -- none was
# made, window.applescript changed after they were made, or
# SOTY_DMG_WINDOW=finder asks for the old way. Finder then lays the image out.
#
# `record` makes the recordings, and believes none of them unseen:
#   1. a small image of each name is laid out by Finder with window.applescript
#      (the layout's one source), and the .DS_Store Finder wrote is taken;
#   2. a second image is made from a folder holding that .DS_Store -- the way
#      package-dmg.sh makes one -- and Finder is asked what each window looks
#      like;
#   3. only if Finder says the same of both are the recordings replaced, and
#      recipe.sha256 set to the digest of the window.applescript they came from.
#
# `check` does the same against the recordings the repository holds, on
# whatever Mac it is run on, and changes nothing. The recorded window is opened
# first, before Finder here has laid out anything of that name.
#
# Finder will not say in words which picture is behind a window. --shots=<dir>
# takes a picture of each window as it stands open, for a person to look at.
#
# The scratch images are made at a fixed path that names nobody. Finder notes
# where an image file lay in what it writes about the volume, and what it writes
# here goes into every download.
set -euo pipefail

fail() { print -u2 -- "$1${2:+: $2}"; exit 1; }
say() { print -u2 -- "dmg-window: $1"; }

mode=${1:-}
[[ "$mode" == record || "$mode" == check || "$mode" == recording ]] \
  || fail DMG_WINDOW_USAGE "expected record, check [--shots=<dir>], or recording <volume>"
shift
here="packaging/macos/dmg-window"
[[ -f "$here/window.applescript" ]] || fail DMG_WINDOW_USAGE "run it from the repository root"
volumes=(Soty Soty-x64)
work=/private/tmp/soty-dmg-window
recipe=$(shasum -a 256 < "$here/window.applescript" | cut -d' ' -f1)

if [[ "$mode" == recording ]]; then
  volume=${1:-}
  [[ -n "$volume" && $# == 1 ]] || fail DMG_WINDOW_USAGE "expected recording <volume>"
  if [[ "${SOTY_DMG_WINDOW:-}" == finder ]]; then
    say "SOTY_DMG_WINDOW=finder asks for a window laid out by Finder"; exit 1
  fi
  if [[ ! -f "$here/$volume.dsstore" || ! -f "$here/recipe.sha256" ]]; then
    say "no recorded window for $volume"; exit 1
  fi
  if [[ "$(<"$here/recipe.sha256")" != "$recipe" ]]; then
    say "window.applescript changed after the windows were recorded; zsh scripts/dmg-window.sh record"; exit 1
  fi
  print -r -- "$here/$volume.dsstore"
  exit 0
fi

shots=""
for argument in "$@"; do
  case "$argument" in
    --shots=?*) shots=${argument#--shots=} ;;
    *) fail DMG_WINDOW_USAGE "unknown argument $argument" ;;
  esac
done
[[ -z "$shots" || "$mode" == check ]] || fail DMG_WINDOW_USAGE "--shots goes with check"

if [[ "$mode" == check ]]; then
  [[ -f "$here/recipe.sha256" ]] || fail DMG_WINDOW_MISSING "no window was ever recorded; zsh scripts/dmg-window.sh record"
  [[ "$(<"$here/recipe.sha256")" == "$recipe" ]] \
    || fail DMG_WINDOW_STALE "window.applescript changed after the windows were recorded; zsh scripts/dmg-window.sh record"
  for volume in $volumes; do
    [[ -f "$here/$volume.dsstore" ]] || fail DMG_WINDOW_MISSING "no recorded window for $volume"
  done
fi
for volume in $volumes; do
  [[ ! -e "/Volumes/$volume" ]] || fail DMG_WINDOW_BUSY "a volume named $volume is mounted; eject it first"
done

# Nothing this script attached stays attached, however it ends.
attached=()
device=""
release_all() {
  local held
  for held in $attached; do
    hdiutil detach -quiet "$held" 2>/dev/null && continue
    sleep 2
    hdiutil detach -force -quiet "$held" 2>/dev/null || print -u2 "dmg-window: could not detach $held"
  done
  attached=()
}
trap release_all EXIT
trap 'exit 130' INT TERM HUP

attach() { # <image> <hdiutil attach options...>; names the device in $device
  local image=$1
  shift
  device=$(hdiutil attach "$@" -noverify -noautoopen "$image" | awk '/Apple_HFS/{print $1; exit}')
  [[ -n "$device" ]] || fail DMG_WINDOW_FAILED "could not attach $image"
  attached+=("$device")
}
detach() {
  sync
  hdiutil detach -quiet "$device" || { sleep 3; hdiutil detach -quiet "$device"; }
  attached=(${attached:#$device})
  device=""
}
# Disk Arbitration reports the device before the volume is mounted, and Finder
# registers it later still; asked first, Finder answers -1728.
seen_by_finder() { # <volume>
  local volume=$1 tick
  for tick in {1..40}; do
    [[ -d "/Volumes/$volume" ]] && break
    sleep 0.25
  done
  [[ -d "/Volumes/$volume" ]] || fail DMG_WINDOW_FAILED "the image did not mount at /Volumes/$volume"
  for tick in {1..60}; do
    if osascript -e "tell application \"Finder\" to exists disk \"$volume\"" 2>/dev/null | grep -q true; then return 0; fi
    sleep 0.5
  done
  fail DMG_WINDOW_FAILED "Finder never saw the disk $volume"
}

# What an image holds beside its window: an app by that name, the shortcut, the
# picture. An empty bundle will do; Finder places it by its name.
stage() { # <folder> [<.DS_Store to give it>]
  local folder=$1
  rm -rf "$folder"
  mkdir -p "$folder/.background" "$folder/Soty.app/Contents"
  ln -s /Applications "$folder/Applications"
  cp "$work/background.png" "$folder/.background/background.png"
  if [[ -n "${2:-}" ]]; then cp "$2" "$folder/.DS_Store"; fi
}

# An image laid out by Finder, as every image used to be. Leaves <dir>/finder.dmg
# and, in <dir>/DS_Store, what Finder wrote into it.
by_finder() { # <volume> <dir>
  local volume=$1 dir=$2 attempt laid_out=0
  stage "$dir/stage"
  hdiutil create -quiet -ov -srcfolder "$dir/stage" -volname "$volume" -fs HFS+ -format UDRW "$dir/finder-rw.dmg"
  attach "$dir/finder-rw.dmg" -readwrite
  seen_by_finder "$volume"
  for attempt in 1 2 3; do
    if osascript "$here/window.applescript" "$volume"; then laid_out=1; break; fi
    say "Finder did not lay the window of $volume out (attempt $attempt of 3)"
    if (( attempt < 3 )); then sleep $(( attempt * 10 )); fi
  done
  (( laid_out )) || fail DMG_LAYOUT_FAILED "Finder did not lay out the window of $volume in 3 attempts"
  detach
  hdiutil convert -quiet "$dir/finder-rw.dmg" -format UDZO -o "$dir/finder.dmg"
  # Read where Finder is not looking, so that reading it writes nothing.
  mkdir -p "$dir/unseen"
  attach "$dir/finder.dmg" -readonly -nobrowse -mountpoint "$dir/unseen"
  cp "$dir/unseen/.DS_Store" "$dir/DS_Store"
  detach
}

# An image made the way package-dmg.sh makes one: the window copied in, and
# Finder not asked. Leaves <dir>/recorded.dmg.
by_recording() { # <volume> <dir> <.DS_Store>
  stage "$2/stage" "$3"
  hdiutil create -quiet -ov -srcfolder "$2/stage" -volname "$1" -fs HFS+ -format UDZO -imagekey zlib-level=9 "$2/recorded.dmg"
}

# What Finder shows for an image opened as a user opens it, read-only. The
# answer is left in $said; with a third argument, so is a picture of the window.
#
# Where the window stands on the screen is not part of the answer. Finder keeps
# it measured from the bottom of the screen it was recorded on, so a taller or
# shorter screen opens the same window higher or lower -- as it always did with
# an image laid out on the release machine. Its size is part of the answer.
said=""
says() { # <image> <volume> [<picture>]
  local image=$1 volume=$2 picture=${3:-} attempt where="" size left top
  said=""
  attach "$image" -readonly
  seen_by_finder "$volume"
  for attempt in 1 2 3; do
    if said=$(osascript - "$volume" <<'APPLESCRIPT'
on run argv
	tell application "Finder"
		tell disk (item 1 of argv)
			open
			delay 2
			set w to container window
			set o to icon view options of w
			set b to bounds of w
			return {"window", (item 3 of b) - (item 1 of b), (item 4 of b) - (item 2 of b), "view", (current view of w) as text, "toolbar", toolbar visible of w, "status bar", statusbar visible of w, "icon size", icon size of o, "arrangement", (arrangement of o) as text, "Soty.app at", position of item "Soty.app" of w, "Applications at", position of item "Applications" of w, "on screen at", item 1 of b, item 2 of b}
		end tell
	end tell
end run
APPLESCRIPT
    ); then break; fi
    said=""
    if (( attempt < 3 )); then sleep $(( attempt * 10 )); fi
  done
  if [[ "$said" == *", on screen at, "* ]]; then
    where=${said##*, on screen at, }
    said=${said%, on screen at, *}
  fi
  if [[ -n "$where" && -n "$picture" ]]; then
    osascript -e 'tell application "Finder" to activate' >/dev/null 2>&1 || true
    sleep 1
    # The window with a margin around it, wherever on the screen it opened.
    size=${${said#window, }%%, view*}
    left=$(( ${where%%, *} - 20 )); top=$(( ${where##*, } - 30 ))
    if (( left < 0 )); then left=0; fi
    if (( top < 0 )); then top=0; fi
    screencapture -x -R"$left,$top,$(( ${size%%, *} + 40 )),$(( ${size##*, } + 60 ))" "$picture" 2>/dev/null \
      || say "no picture of $volume could be taken on this Mac"
  fi
  osascript -e "tell application \"Finder\" to close container window of disk \"$volume\"" >/dev/null 2>&1 || true
  detach
  [[ -n "$said" ]] || fail DMG_WINDOW_FAILED "Finder would not describe the window of $volume"
}

rm -rf "$work"
mkdir -p "$work"
[[ -z "$shots" ]] || mkdir -p "$shots"
say "drawing the background"
swiftc packaging/DmgBackground.swift -o "$work/DmgBackground" -framework AppKit
"$work/DmgBackground" "$work/background.png" "$PWD/apps/web/public/soty-header-logo-light.svg"

differ=0
for volume in $volumes; do
  dir="$work/$volume"
  mkdir -p "$dir"
  if [[ "$mode" == check ]]; then
    say "$volume: an image with the recorded window"
    by_recording "$volume" "$dir" "$here/$volume.dsstore"
    says "$dir/recorded.dmg" "$volume" "${shots:+$shots/$volume-recorded.png}"
    recorded=$said
    say "$volume: an image laid out by Finder"
    by_finder "$volume" "$dir"
    says "$dir/finder.dmg" "$volume" "${shots:+$shots/$volume-finder.png}"
    finder=$said
  else
    say "$volume: an image laid out by Finder"
    by_finder "$volume" "$dir"
    says "$dir/finder.dmg" "$volume"
    finder=$said
    say "$volume: an image with the window Finder just wrote"
    by_recording "$volume" "$dir" "$dir/DS_Store"
    says "$dir/recorded.dmg" "$volume"
    recorded=$said
  fi
  print -r -- "$volume, laid out by Finder: $finder"
  print -r -- "$volume, recorded window:    $recorded"
  if [[ "$finder" != "$recorded" ]]; then
    differ=1
    print -u2 -- "DMG_WINDOW_DIFFERS: Finder shows the recorded window of $volume differently from the one it laid out"
  fi
done
(( ! differ )) || exit 1

if [[ "$mode" == record ]]; then
  for volume in $volumes; do
    cp "$work/$volume/DS_Store" "$here/$volume.dsstore.partial"
    mv "$here/$volume.dsstore.partial" "$here/$volume.dsstore"
  done
  print -r -- "$recipe" > "$here/recipe.sha256.partial"
  mv "$here/recipe.sha256.partial" "$here/recipe.sha256"
  say "recorded ${(j:, :)volumes} from window.applescript $recipe"
else
  say "the recorded windows are the ones Finder lays out on this Mac"
fi
