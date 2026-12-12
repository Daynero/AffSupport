#!/bin/zsh
# Installs the monitor for the current user and starts it at every login.
#   tools/release-monitor/install.sh            install (after build.sh) and start
#   tools/release-monitor/install.sh --remove   stop it and remove both
# The app goes to ~/Applications; a LaunchAgent starts it at login. "Вийти" in
# the panel quits it until the next login (a crash is restarted).
set -euo pipefail
here=${0:A:h}
label=com.soty.release-monitor
app="$HOME/Applications/Soty Release.app"
agent="$HOME/Library/LaunchAgents/$label.plist"
domain="gui/$(id -u)"

launchctl bootout "$domain/$label" 2>/dev/null || true
if [[ ${1:-} == --remove ]]; then
  rm -rf "$app" "$agent"
  echo "removed"
  exit 0
fi

[[ -d "$here/build/Soty Release.app" ]] || { echo "run build.sh first" >&2; exit 1; }
mkdir -p "$HOME/Applications" "$HOME/Library/LaunchAgents"
rm -rf "$app"
cp -R "$here/build/Soty Release.app" "$app"
cat > "$agent" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key><array><string>$app/Contents/MacOS/SotyReleaseMonitor</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ProcessType</key><string>Interactive</string>
</dict>
</plist>
PLIST
launchctl bootstrap "$domain" "$agent"
echo "installed: $app (starts at login)"
