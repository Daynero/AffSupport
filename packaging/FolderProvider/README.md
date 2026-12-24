# A space as a folder on a Mac

`Core` decides everything and knows neither the Finder nor AppKit. `Extension` carries the questions of the system to
it and the answers back. `Tests/prove-rules.mjs` builds the core, runs its tests, and shows for each rule that a test
falls without it; it runs only in the cloud (`space-folder-mac.yml`). `build.sh` makes the extension, unsigned.

## What the app does

The app compiles `Core/*.swift` too. Each folder has its place in the group of both: `Folders/<domain>/`.

1. **Build.** `build.sh <App>/Contents/PlugIns <id>.folder-provider <group> <version> <build>`, then sign it with
   `Extension/FolderProvider.entitlements`, the placeholder group replaced by the same one. The app declares the type
   `.sotycatalog`.
2. **Turn on.** `Shelf(group:domain:)`: `passes`, then `save(settings)`, then add the domain. A new domain may be
   switched off by the system, and right after an installation −2001 and −2014 want another try.
3. **Show** `board/state.json`: the connection, how many files wait, the questions, the problems, what could not be
   brought back. `replaced.json`, `returned.json`, `launched.json` are the notices: a greater `number` is a new one,
   and `Board.dismiss` closes it. A file that cannot be read is the same as none.
4. **Answer** through `Deletions.answer`, `Outbox.retry`, `Board.dismiss`, and then `signalEnumerator(.workingSet)`.
   Nothing else: only the extension calls `settle`. «Видалити» is sent only when that button was pressed; to close the
   window, Enter and Esc are not it.
5. **Wake.** `state.wake` is when the extension has something to do. Later than 30 s after it: signal the working set,
   which starts the extension again. The same for a message of the realtime channel, and after sleep.
6. **Sign in.** `connection == signIn`: after the new pass, `signalErrorResolved(.notAuthenticated)`.
7. **Open.** Watch `board/open.json`, take `Board.toOpen(now:)`, and open only an address that begins with `site`.
8. **Keep on this computer.** Walk the kept folders and ask for what is not there. What is not to be kept and is still
   on the disk (it was open): `evictItem` again, later.
9. **Turn off.** First what has not been sent, then the domain, then `Folders/<domain>`.

## Ten steps on a live Mac

Nothing here has been seen with this code: the probe had its own. A test space, two accounts, one without the right to
delete.

1. Turn the folder on. The list is whole, a folder of 3,000 files too; the texts of the menu are Ukrainian on a
   Ukrainian Mac and English on an English one, never `keep` or `release`.
2. Copy in a file of 2 GB, a folder with folders, a symbolic link and `.DS_Store`. The link and `.DS_Store` stay on
   this Mac; the rest is in Soty, once each.
3. Render for 5 minutes into the folder, with a pause of 15 s while the file is open. Not one half version is in Soty,
   and the whole one leaves within 15 s of its end. Write down the times of change of the copy and of the live file:
   they must be equal to 1 ms, or no file ever leaves.
4. Rename, move, and save a document from its program five times in a row. The id in Soty stays the same.
5. Delete a file and a folder; ⌘Z. The trash of the Mac shows what lies in the folder; after ⌘Z all is in its place in
   Soty. Then empty the trash: in Soty it stays for seven days.
6. A video of a catalogue, a catalogue, a folder with ten catalogues, several files with one of them: the four windows
   before the deletion, with the names. The same with `rm`: the video comes back.
7. The account without the right: one window, one button, for a file, a folder and for taking out. Its own file of the
   last hour goes without a window.
8. Delete 200 files, and 60 files in groups of 10: one question with the whole sum. «Повернути» brings all back. Kill
   the extension while the question stands: it is still there.
9. No network for ten minutes: change, delete, replace. Then network: all goes once, in order. An expired pass: the
   folder says that one must sign in, and after it everything goes on.
10. «Зберігати на комп'ютері» for a folder: everything comes, the badge is there, also at the files. «Не зберігати»:
    the room is free again. «Відкрити в Soty» opens the file, and with several chosen the line is not there.
