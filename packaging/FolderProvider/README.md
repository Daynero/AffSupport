# A space as a folder on a Mac

`Core` decides everything and knows neither the Finder nor AppKit. `Extension` carries the questions of the system to
it and the answers back. `Tests/prove-rules.mjs` builds the core, runs its tests, and shows for each rule that a test
falls without it; it runs only in the cloud (`space-folder-mac.yml`). `build.sh` makes the extension, unsigned.

## What the app does

`App` is this side of the folders. The launcher compiles `Core/*.swift`, `App/*.swift` and `App/Mac/*.swift` and calls
only `FolderService(support:)` and `start()`. `FolderKeeper` decides and is tested; `App/Mac` asks the system and is
only compiled. Each folder has its place in the group of app and extension: `Folders/<domain>/`, with the record of the app
in `app.json`. The record is on the disk before anything is done about it, so an app that was ended goes on from there.

1. **Nothing before the page asks.** `FolderService` is nil in a Soty without the extension, without the right to the
   group, or signed by another team than the one the group is named after. Then `AGENT_SPACE_FOLDER=0`, and the page has no
   such button. And until the first `prepare` the app asks neither the system nor the server anything.
2. **Turn on.** `prepare` makes a secret and gives out its hash; `connect` comes when the server has said yes: record,
   settings, pass, domain. Right after an installation the system does not know the extension (−2001, −2014): it is asked
   again for a minute. A new domain may be switched off, and the page shows how to let it in.
3. **Show** what lies in `board/`: the state, the questions, the problems and the notices. See «The files the app shows».
4. **Answer** as in «How the app answers». Only the extension calls `settle`.
5. **Wake.** `state.wake` is when the extension has something to do. 30 s after it, and with a message of the realtime
   channel: the working set is signalled, which starts the extension. After sleep, and when a channel has nothing to say,
   the server is asked: `/check` twice an hour for all the folders at once.
6. **Sign in.** `connection == signIn`: after the new pass, `signalErrorResolved(.notAuthenticated)`. A pass lasts 90
   days and is renewed in its last 30, by the extension or by the app.
7. **Open.** `board/open.json`, taken with `Board.toOpen(now:)`, and a `.sotycatalog` that was opened in the Finder. Only
   an address inside `site` is opened, for anybody can write such a file.
8. **Keep on this computer.** What is to be kept and is not here is asked for, two files at a time, not on a low battery
   and not beyond the room there is. Over the limit of room the files go that nobody has opened longest. A file that was
   open while the room was being made stays until the limit or «Звільнити» comes to it again. For the limit, «Звільнити»
   and «Не зберігати» alike the server is asked first: without its answer nothing goes, nor anything of a space that was
   brought back from a copy, nor a file that the space no longer has. What lies in the trash of the Mac, or in a folder
   that was taken out of it, may be the last copy.
9. **After an update** that shows the files in another way, and only then, everything is offered to the system once more:
   it reads every file that is here for it. `Face.form` counts these ways, and whoever changes `Extension/Item.swift` or
   the facts of `Face` raises it.
10. **Turn off.** What has not been sent is copied to `~/Soty – не надіслано/<space>, <day> <time>`, compared, and only
    then does the domain go, with `.preserveDirtyUserData`, and after it `Folders/<domain>`. The same for «Вийти», another
    person, a right that was taken away and a space of another history. What fails is begun again after a minute, and until
    then the folder stays. Of a space of another history everything that is on the disk is put aside, sent or not: the
    space may have lost it with the copy. A folder that is off in the settings of the Mac cannot be read, and there the
    system does it, with `.preserveDownloadedUserData`; the note and the notice lead to the place it names. The server
    may have closed the folder before this Mac has heard of the copy. It names its history (`epoch`) with the refusal,
    and when that is another one, everything is put aside too, but no new folder comes. This is written into `app.json`
    before anything is taken away.
11. **What cannot be read** is no reason to take anything away. A record of a folder (`app.json`) or its files that a
    newer Soty has left, or the disk does not give: the folder stays, the page is told `update`, and it is tried again
    with every look. Only the person can end such a folder.

### The agent and the app

The agent is a child of the launcher and has no way to the system. They speak through `<support>/space-folder`, 0700:

- `asks/<uuid>.json`, 0600, from the agent. The app answers in `answers/<uuid>.json`: `{}`, `{"error": "…"}`, or for
  `prepare` `{"pass": {…}}` with the hash. The secret never leaves the group. A question older than 10 s is thrown away, and
  so is an answer that nobody has taken for a minute.
- `board.json` from the app: what the page shows, `SpaceFolderBoard` of `packages/shared/src/space-folder.ts`.

`Examples/app.json` has every question, every answer and a full board. The tests of both sides hold themselves against it.

A session that is over is not «Вийти». The agent says who is signed in, and says nothing when nobody is: only `sign-out`,
which the page sends for the button, and another person take the folders away. Who is signed in is said again, with
pauses of a second up to a minute, until the app has answered. `sign-out`, `turn-off` and `answer` need no fresh word of the
server about the subscription; the rest does.

## In a package

`scripts/add-folder-provider.sh` puts the extension into `Contents/PlugIns` and the group, the public key and the type
`.sotycatalog` into the Info.plist of the app; `scripts/sign-mac-app.sh` signs both for the group. It happens only when the
packager is told the team: `SOTY_FOLDER_TEAM_ID`, for the hosted build a variable of the repository, and the same on the
release machine. Without it the package is what it was before there were folders. Beta has a folder with `--space-folder`
and the Developer ID in `SOTY_SIGNING_IDENTITY`; dev has none.

**These names never change**: another name is another folder, and what was not sent yet lies in the old one.

| What      | Name                                                          |
| --------- | ------------------------------------------------------------- |
| extension | `<bundle id>.folder-provider`                                 |
| group     | `<Team ID>.<bundle id>`                                       |
| domain    | `<id of the space>-<id of the person>`, both in small letters |

## Going back to a Soty without the folder

1. Take the flag of the folder off. The server answers `FOLDER_OFF`, and every running Soty puts aside what was not sent
   and takes its folder away.
2. Wait until the connections are closed.
3. Only then go back.

Without the first two steps the older launcher finds a folder it knows nothing about. It asks the system nothing, touches
neither the group nor the files, and shows no error; its agent has no `space-folder-v1`, so the page has no window for the
folder. The system has no extension to call any more: what is on the disk stays there, what is only in the space does not
open, and nothing is sent. What the system does with such a folder later is **not measured**. A newer Soty put over it finds
its record and goes on: the queue and the pass are in the group. If the system has dropped the folder meanwhile, Soty
forgets it after a minute, and what was not sent lies where the system has laid it.

## The files the app shows

All in `Folders/<domain>/board/`, UTF-8 JSON, replaced whole, so a watcher of the folder never reads a half. The app
reads them with `Board(folder:)`: `state()`, `event(_:)`. Times are seconds since 1970 with a fraction. A key without a value is absent and never `null`. No file, or one that cannot be read, means the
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
  "problems": [
    {
      "item": "0b7e…",
      "name": "a.mp4",
      "code": "QUOTA",
      "at": 1798100000.5,
      "parent": "77c1…",
      "since": 1798000000.5
    }
  ],
  "left": [{ "group": "91AF…", "files": 50, "until": 1798700000.5 }],
  "wake": 1798100003.5
}
```

`connection` is one of:

| Value          | What it is                                          | The app                                       |
| -------------- | --------------------------------------------------- | --------------------------------------------- |
| `good`         | the server has answered last time                   | «Усе надіслано» when `waiting` is 0           |
| `offline`      | no connection, or the server is not well: `isDown`  | «Немає мережі, 3 файли чекають»               |
| `signIn`       | the pass is over; files and queue stay              | «Увійдіть у Soty»                             |
| `hold`         | the space is closed for changes: its plan has ended | «Тариф скінчився, 3 файли чекають»            |
| `removed`      | the person no longer has this folder: `why`         | what was not sent is put aside, then turn off |
| `updateSoty`   | this version is too old                             | the update                                    |
| `otherHistory` | the space was brought back from a copy              | put aside all, and add the folder anew        |

- `isDown`: `true` when the connection is `offline` and the server has answered, but only with an error: «Soty не
  відповідає, 3 файли чекають». Absent otherwise.
- `hasOtherHistory`: `true` when the server has named another history of the space with its refusal, whatever the
  connection is called: the list and the queue are not to be believed. Absent otherwise.
- `why`: the reason of the server for `removed`, `SIGNED_OUT` and `UNMOUNTED` among them; absent when it gave none. A
  computer that was closed for a reason that does not end the folder (`REPLACED`, or one that is not known here) is
  `signIn`.
- `waiting`: changes that have not left, those of an answered question too.
- `questions`: usually one. `files` is the whole sum. `gone` of them are in the trash of Soty already, until `until`;
  `until` is absent when `gone` is 0. `folder` is the name for the title; absent when the files lay in several, and
  then the title has the name of the space. `catalogs` stay with their videos; 0: no such line.
- `problems`: one at most for each `item`, a row in the window. None has a notice of its own: see «Files that are not
  sent». `item` of a file that has never left is a number of the system and not of Soty: hand it back as it is. A row
  goes by itself when the file has left, or is no longer in the folder, and never because of its age. `parent` is only at
  a file that has never left: the folder it lies in. `since` is when it was refused first; absent when that is `at`.
- `left`: «Повернути» could not bring these back. «50 файлів лежать у кошику Soty до 31 грудня». Shown once, then
  `board.change { $0.left.removeAll { $0.group == … } }`.
- `wake`: see «Wake» above. Absent: nothing to do.

| `code` of a problem  | Text                             | Button                            |
| -------------------- | -------------------------------- | --------------------------------- |
| `STILL_OPEN`         | «Програма ще не закрила файл»    | none: it leaves when it is closed |
| `QUOTA`              | no room in the space             | «Пам'ять простору»                |
| `TOO_LARGE`          | larger than the space lets in    | «Показати у Finder»               |
| `PROGRAM`            | a program for the Mac stays here | «Показати у Finder»               |
| `GONE`               | Soty has erased it, see below    | «Показати у Finder»               |
| any other, `UNKNOWN` | «Не вдалося надіслати»           | «Повторити»                       |

`GONE`: a file was taken out of the trash of this Mac after its seven days in Soty. When its content is on this Mac it
goes to Soty as a new file, and there is no such row. The row is for a file nobody has the content of any more, and for a
folder: what lies in it is sent when it is copied out.

### Files that are not sent

While the folder works, the app says «3 файли не надіслано» with «Показати», which opens the window of the folder. One
notice for the whole folder, `<domain>.unsent`, and it goes when all the files it was about have left.

| What stands in the way                                       | Told after                 |
| ------------------------------------------------------------ | -------------------------- |
| the plan has ended                                           | at once                    |
| no pass, an old Soty, or a reason at the file itself         | 30 minutes                 |
| no network, or the server is not well                        | an hour                    |
| nothing that has a name, and the file was put off            | a day                      |
| a program has the file open, or it leaves for the first time | never: it leaves by itself |

About the same files once a day, about a new one an hour after the last notice at the earliest. For ten minutes after a
start of Soty and after a sleep nothing is said. What was told is in `app.json`, so a restart does not say it again.

The number may be too small: the system names no file that it has never offered, and without a connection it may not
offer what is put into the folder. Such a file goes when the connection is back. For the same reason a folder that is to
be turned off when all is sent stays until the connection has been good for a minute.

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
the notice when it came. `newItem` and `newName` are only in `replaced`, `group` and `tasks` are only in `launched`. The same rows stand in the window of the folder, for those
who have forbidden notices.

| `kind`     | `reason.code`                                       | Text                                                                                       | Button                  |
| ---------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------ | ----------------------- |
| `replaced` | `inUse`, `names`: the catalogues                    | «Каталог „А“ лишився на старому відео» · «Нове поруч: „Реклама 2.mp4“»                     | «Підмінити в каталозі»  |
|            | the same with `offline: true`                       | «Поки не було зв'язку, ти замінив відео. Каталог „А“ лишився на старому» · «Нове поруч: …» | «Підмінити в каталозі»  |
| `returned` | `inUse`, `names`                                    | «Відео потрібне каталогу „А“»                                                              | «Відкрити»              |
|            | `catalog`                                           | «Каталог лишиться. Видаляють його в Soty»                                                  | «Відкрити»              |
|            | `noRight`                                           | no right to delete here                                                                    | none                    |
|            | `changed`: somebody has changed it meanwhile        | the file has come back with the new version                                                | «Показати у Finder»     |
|            | `kept`, and every code the app does not know        | the file has come back                                                                     | «Показати у Finder»     |
| `launched` | `launched`, `names`: the launches; the file is gone | «Файл був у запуску „Х“»                                                                   | «Повернути» (see below) |
|            | the same with `tasks`; `names` may be empty then    | «Файл був у завданні „Y“», «Файл був у запуску „Х“ та завданні „Y“»                        | «Повернути»             |

A launch or a task without a name is `""` in its list, and the text then has the word alone: «Файл був у завданні».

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
   Then keep a file open for 11 minutes without writing: the window of the folder names it, and there is no notice, not
   after half an hour either. A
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
   folder says that one must sign in, and after it everything goes on. Without the network for more than an hour: one
   notice with the number of files, and it goes by itself when they are sent. **Write down** whether a new file that was
   put in without the network is in that number, how long after the network is back it leaves, and whether a file that
   was coming down is in it: it must not be.
10. «Зберігати на комп'ютері» for a folder: everything comes, the badge is there, also at the files. «Не зберігати»:
    the room is free again. «Відкрити в Soty» opens the file, and with several chosen the line is not there.

What the app adds to look at:

11. A Soty just installed or updated: no window, no question of the system and no icon before the page has turned the
    folder on. In particular nothing about the files of other programs.
12. Turn off with files that are still being sent, with the network and without; «when all is sent» without the network
    stays, and goes about a minute after all has left; «Вийти»; sign in as another person. The
    folder in the home folder has them all, with the note. The same for a folder that was switched off in the settings of
    the Mac: **write down** where the system lays what was not sent, and whether it tells.
13. Take the folder away in the settings of the Mac: after a minute the page offers to turn it on.
14. The notices: the first one is asked for only after the folder is there; «Повернути» and «Показати» work, also when the
    click has started Soty. A file larger than the space lets in: a notice after half an hour, none after a restart, and
    it goes when the file is taken out. A deleted file of a task: the notice names the task.
15. The names of files that are being sent and how far they are, in the window of the folder.
16. A limit of 10 GB with 12 GB opened: what was opened last stays. Is the time of opening true, also after Spotlight has
    gone over the files?
17. A change in Soty is in the Finder within seconds, after the Mac has slept too.
18. A catalogue in the folder: its icon, no ending in its name, and a double click opens it in the browser of the person,
    also when Soty was not running.
19. The actions of Soty in the Finder are not there in the folder, and are there everywhere else.
20. An older Soty over a folder, and a newer one over that.

What only the system can answer about a file that must not be lost:

21. Delete a file that is on this Mac, erase it in Soty, and take it out of the trash of the Mac; the same with the network
    off until after the ⌘Z. It lies in its place with its content, and in Soty it is a new file. **Write down** whether the
    extension may read it at the place the system names, whether the system takes the answer with another id, and whether
    the file stayed in the trash until it was erased in Soty. Then the same with a file whose content is only in Soty: it
    stays with an error, and does not vanish. While an erased file still lies in the trash of the Mac, and once more when
    it lies in a folder that was taken out of the trash: «Звільнити», a limit below what is here, and «Не зберігати» at
    the file and at the folder. It opens after each of them. **Write down** whether the system names such a file among
    those on this disk, and whether it lets its content go by itself when the disk is nearly full. The same three with the
    network off: nothing goes.
22. Delete a file and at once save another one with its name in its place: the deletion stands, and the new file is in Soty.
    **Write down** which id `getIdentifierForUserVisibleFile` gives for the new one before it was sent.
23. Copy in a file and take the disk it comes from away in the middle. No folder with its name is in Soty.
24. Bring the space back from a copy while the folder is on. Everything that was on the disk is in the home folder, the note
    says why, and the folder is built anew. The same with the Mac asleep during it. The same with the folder switched off
    in the settings of the Mac, and a file among those here that was sent after the copy was made: **write down** where
    the system lays the files, that this one is among them, that the note and the notice lead there, and whether the
    place is still there after the folder was built anew. Then with the folder closed for the person in Soty before this
    Mac has heard of the copy: everything is in the home folder, and no new folder comes.
25. Update Soty over a folder of 10,000 files: nothing is read again (`fs_usage` on the extension, the traffic of the
    server). Then a build with a greater `Face.form`: **write down** how long the system asks.
