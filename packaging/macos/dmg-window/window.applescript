-- The window a Soty disk image opens with: the app on the left, the
-- Applications shortcut on the right, the picture behind them.
--
--   osascript packaging/macos/dmg-window/window.applescript <volume name>
--
-- Finder keeps what this sets in the volume's .DS_Store. That file is recorded
-- once per volume name (zsh scripts/dmg-window.sh record) and copied into every
-- image, so that making one needs no Finder. This script is what the recordings
-- are made from, and how an image is laid out when there is none to copy.
--
-- recipe.sha256 beside it holds this file's digest as it was when the windows
-- were recorded. Change a byte here and the recordings are stale: images are
-- laid out by Finder again, and the tests are red, until `record` is run.
on run argv
	set volumeName to item 1 of argv
	tell application "Finder"
		tell disk volumeName
			open
			set current view of container window to icon view
			set toolbar visible of container window to false
			set statusbar visible of container window to false
			set bounds of container window to {120, 120, 780, 520}
			set theViewOptions to the icon view options of container window
			set arrangement of theViewOptions to not arranged
			set icon size of theViewOptions to 104
			set background picture of theViewOptions to file ".background:background.png"
			set position of item "Soty.app" of container window to {175, 205}
			set position of item "Applications" of container window to {485, 205}
			close
			open
			update without registering applications
			delay 2
		end tell
	end tell
end run
