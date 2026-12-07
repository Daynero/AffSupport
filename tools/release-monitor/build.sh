#!/bin/zsh
# Builds "Soty Release.app" from this SwiftPM package — no Xcode project.
#   tools/release-monitor/build.sh            → tools/release-monitor/build/Soty Release.app
# Run it through the machine lock like every build:
#   /Volumes/LaCie/DevData/Soty/perf-team/heavy.sh tools/release-monitor/build.sh
set -euo pipefail
here=${0:A:h}
cd "$here"
swift build -c release --product SotyReleaseMonitor
bin=$(swift build -c release --show-bin-path)
app="$here/build/Soty Release.app"
rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp "$bin/SotyReleaseMonitor" "$app/Contents/MacOS/SotyReleaseMonitor"
cp Support/Info.plist "$app/Contents/Info.plist"
# Ad-hoc signature: enough for a local app to run and post notifications.
codesign --force --sign - --identifier com.soty.release-monitor "$app"
echo "$app"
