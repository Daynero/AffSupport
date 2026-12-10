#!/bin/zsh
set -euo pipefail
# Renders «Обідок» pictures with the launcher's own Swift renderer, so a committed
# picture can never drift from what the menu bar draws.
#   zsh scripts/render-obidok-icons.sh finder packaging/FinderExtension/Resources
#   zsh scripts/render-obidok-icons.sh shots <dir>
mode="${1:?Pass finder or shots}"
out="${2:?Pass an output directory}"
work=$(mktemp -d "${TMPDIR:-/tmp}/obidok.XXXXXX")
trap 'rm -rf "$work"' EXIT
swiftc -O -module-cache-path "$work/cache" \
  packaging/MenuBar/ObidokIcon.swift scripts/obidok/main.swift \
  -o "$work/obidok" -framework AppKit
"$work/obidok" "$mode" "$out"
