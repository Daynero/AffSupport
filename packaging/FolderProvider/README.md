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
3. **Show** what lies in `board/`: the state, the questions, the problems and the notices. See «The files the app shows».
4. **Answer** as in «How the app answers». Only the extension calls `settle`.
5. **Wake.** `state.wake` is when the extension has something to do. Later than 30 s after it: signal the working set,
   which starts the extension again. The same for a message of the realtime channel, and after sleep.
6. **Sign in.** `connection == signIn`: after the new pass, `signalErrorResolved(.notAuthenticated)`.
7. **Open.** Watch `board/open.json`, take `Board.toOpen(now:)`, and open only an address that begins with `site`.
8. **Keep on this computer.** Walk the kept folders and ask for what is not there. What is not to be kept and is still
   on the disk (it was open): `evictItem` again, later.
9. **Turn off.** First what has not been sent, then the domain, then `Folders/<domain>`.

## The files the app shows

All in `Folders/<domain>/board/`, UTF-8 JSON, replaced whole, so a watcher of the folder never reads a half. The app
compiles `Core/Board.swift` and reads them with `Board(folder:)`: `state()`, `event(_:)`. Times are seconds since 1970
with a fraction. A key without a value is absent and never `null`. No file, or one that cannot be read, means the
defaults: nothing to show. Codes the app does not know may come: they have a text too.

### `state.json`, always the whole truth

```json
{
  "version": 1,
  "connection": "good",
  "waiting": 3,
  "questions": [
    {
      "group": "5E2C…",
      "files": 190,
      "gone": 50,
      "until": 1798700000.5,
      "folder": "Реклама",
      "catalogs": 10
    }
  ],
  "problems": [{ "item": "0b7e…", "name": "a.mp4", "code": "QUOTA", "at": 1798100000.5 }],
  "left": [{ "group": "91AF…", "files": 50, "until": 1798700000.5 }],
  "wake": 1798100003.5
}
```

`connection` is one of:

| Value          | What it is                                          | The app                                       |
| -------------- | --------------------------------------------------- | --------------------------------------------- |
| `good`         | the server has answered last time                   | «Усе надіслано» when `waiting` is 0           |
| `offline`      | no connection, or the server is not well            | «Немає мережі, 3 файли чекають»               |
| `signIn`       | the pass is over; files and queue stay              | «Увійдіть у Soty»                             |
| `hold`         | the space is closed for changes: its plan has ended | «Тариф скінчився, 3 файли чекають»            |
| `removed`      | the person no longer has this folder                | what was not sent is put aside, then turn off |
| `updateSoty`   | this version is too old                             | the update                                    |
| `otherHistory` | the space was brought back from a copy              | take the folder away and add it anew          |

- `waiting`: changes that have not left, those of an answered question too.
- `questions`: usually one. `files` is the whole sum. `gone` of them are in the trash of Soty already, until `until`;
  `until` is absent when `gone` is 0. `folder` is the name for the title; absent when the files lay in several, and
  then the title has the name of the space. `catalogs` stay with their videos; 0: no such line.
- `problems`: one at most for each `item`, a row in the window and **never a notice**. `item` of a file that has never
  left is a number of the system and not of Soty: hand it back as it is. A row goes by itself when the file has left,
  and after a day.
- `left`: «Повернути» could not bring these back. «50 файлів лежать у кошику Soty до 31 грудня». Shown once, then
  `board.change { $0.left.removeAll { $0.group == … } }`.
- `wake`: see «Wake» above. Absent: nothing to do.

| `code` of a problem  | Text                              | Button                            |
| -------------------- | --------------------------------- | --------------------------------- |
| `STILL_OPEN`         | «Програма ще не закрила файл»     | none: it leaves when it is closed |
| `QUOTA`              | no room in the space              | «Пам'ять простору»                |
| `TOO_LARGE`          | larger than the space lets in     | «Показати у Finder»               |
| `PROGRAM`            | a program for the Mac stays here  | «Показати у Finder»               |
| `GONE`               | its seven days in the trash ended | «Показати у Finder»               |
| any other, `UNKNOWN` | «Не вдалося надіслати»            | «Повторити»                       |

### `replaced.json`, `returned.json`, `launched.json`: the notices

One file for each kind and one notice for each file, however many entries it has.

```json
{
  "version": 1,
  "kind": "replaced",
  "number": 7,
  "entries": [
    {
      "item": "0b7e…",
      "name": "Реклама.mp4",
      "reason": { "code": "inUse", "names": ["А"] },
      "newItem": "4c1d…",
      "newName": "Реклама 2.mp4",
      "number": 7,
      "offline": false
    }
  ]
}
```

`number` grows with every entry. The app remembers the last one it has shown for each kind: a greater one is a new
notice in the place of the old. It never goes back, also when all entries are gone. The `number` of an entry is that of
the notice when it came. `newItem` and `newName` are only in `replaced`, `group` is only in `launched`. The same rows stand in the window of the folder, for those
who have forbidden notices.

| `kind`     | `reason.code`                                       | Text                                                                                       | Button                  |
| ---------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------ | ----------------------- |
| `replaced` | `inUse`, `names`: the catalogues                    | «Каталог „А“ лишився на старому відео» · «Нове поруч: „Реклама 2.mp4“»                     | «Підмінити в каталозі»  |
|            | the same with `offline: true`                       | «Поки не було зв'язку, ти замінив відео. Каталог „А“ лишився на старому» · «Нове поруч: …» | «Підмінити в каталозі»  |
| `returned` | `inUse`, `names`                                    | «Відео потрібне каталогу „А“»                                                              | «Відкрити»              |
|            | `catalog`                                           | «Каталог видаляють у Soty»                                                                 | «Відкрити»              |
|            | `noRight`                                           | no right to delete here                                                                    | none                    |
|            | `changed`: somebody has changed it meanwhile        | the file has come back with the new version                                                | «Показати у Finder»     |
|            | `kept`, and every code the app does not know        | the file has come back                                                                     | «Показати у Finder»     |
| `launched` | `launched`, `names`: the launches; the file is gone | «Файл був у запуску „Х“»                                                                   | «Повернути» (see below) |

### `open.json`

`{"address": "https://…", "at": 1798100000.5}` when «Відкрити в Soty» was chosen in the Finder. Not to be read: take it
with `Board.toOpen(now:)`, which gives each wish out once and none that is older than 10 s.

## How the app answers

```swift
let folder = shelf.folder
let deletions = try Deletions(folder: folder.appendingPathComponent("deletions"), mirror: Mirror(folder: folder))
let stage = try deletions.answer(.delete, to: question.group, shown: question.files, now: Date())
```

- **The question.** «З папки „Реклама“ зникло 190 файлів. Видалити їх із простору для всіх?» · «Їх можна повернути з
  кошика Soty до 31 грудня.» (today + 7 days; with `gone` instead: «50 із них уже в кошику Soty, до 31 грудня.») ·
  «10 каталогів і їхні відео лишаться, посилання працюють.» · «Видалити» `.delete`, «Повернути» `.putBack`. Only the
  button «Видалити» is `.delete`. To close the window, Enter and Esc answer nothing, and the question stays.
- `shown` is the number the person has seen. When `stage` is `.ask` again, more has vanished meanwhile and **nothing is
  decided**: show the new number. Anything else: decided.
- After an answer the question stays in `state.json` until the extension has seen it. The app keeps in mind which
  `group` with which `files` it has answered. The same `group` with another number is a new question: the server may
  count more than this computer.
- **«Повторити»**: `Outbox(folder: folder).retry(problem.item)`; without an argument, everything.
- **A notice** that was closed or answered: `board.dismiss(.returned, item: entry.item, upTo: event.number)`; without
  `item`, all that the person has seen of it. What came later stays.
- **«Повернути» of `launched`**: `Outbox(folder: folder).wantBack(party: entry.group)`. The extension brings back all
  that was deleted together with the file, also after a restart and as soon as there is a connection, and the notice
  goes then. `false`: it is older than the trash of Soty.
- **After each answer** `signalEnumerator(for: .workingSet)`, and after «Повторити» also `signalErrorResolved` with
  `.cannotSynchronize` and `.insufficientQuota`.

## Ten steps on a live Mac

Nothing here has been seen with this code: the probe had its own. A test space, two accounts, one without the right to
delete.

1. Turn the folder on. The list is whole, a folder of 3,000 files too; the texts of the menu are Ukrainian on a
   Ukrainian Mac and English on an English one, never `keep` or `release`.
2. Copy in a file of 2 GB, a folder with folders, a symbolic link and `.DS_Store`. The link and `.DS_Store` stay on
   this Mac; the rest is in Soty, once each.
3. Render for 5 minutes into the folder, with a pause of 15 s while the file is open. Not one half version is in Soty,
   and the whole one leaves within 15 s of its end. **Write down** for the finished file, for a copied one and for a
   saved document: the time of change of the copy that the system hands over, that of the file in the folder, and their
   difference in milliseconds; and how long after its end each file left. A difference of 1 ms and more means that this
   Mac does not keep the time in the copy: such files leave only after 60 s of silence, and the rule has to change.
   Then keep a file open for 11 minutes without writing: the window of the folder names it, and there is no notice. A
   render that grows for 11 minutes is not named. A call to the extension lasts up to 43 s: does the system bear it?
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
