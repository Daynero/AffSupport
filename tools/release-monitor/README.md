# Soty Release monitor

A macOS menu-bar app that tells the owner, in Ukrainian and without opening a
terminal, the four things they ask about a release:

- **is it moving** — the symbol in the menu bar (and the percentage);
- **where it is** — "Етап 10 з 15 · Публікація збірок";
- **roughly how long is left** — "≈ 45 хв до кінця · о 18:05";
- **does it need them** — "Потрібна твоя увага" and one sentence why.

It also posts system notifications: release started, the big milestones (beta
ready, Mac builds signed, Windows checked, builds published), done on next,
needs attention, looks stuck, a step running much longer than usual. They
are alerts, so they stay on screen until dismissed.

**It only reads.** It starts, stops and repairs nothing; the one action in the
panel opens the run directory in Finder. The one process it starts is the
read-only channel check, once an hour:
`node scripts/release-preflight.mjs --only=channel --json` from the run's
worktree (or `defaults write com.soty.release-monitor channelRepository <path>`),
which reads the channel's state and makes two GET requests to production and
next. An answer that needs attention becomes a yellow note; a check that could
not run (exit 2) shows nothing.

Two more things the owner asked for:

- **the overnight verdict** — once the runner has checked everything that broke
  releases before (up to the Windows check), "Можна йти" with the finish time,
  or "Не йди" and what to do; until then "Поки не йди" and when the verdict
  will come. A loud notification either way, and a one-line summary when the
  owner is back at the Mac after an hour or more away;
- **whether the Mac is about to be busy** — one line, only when heavy local
  work runs now or starts within ten minutes ("Mac зайнятий ~8 хв (бета)");
  nothing when everything near is in the cloud. Each step's load comes from
  what the runner declares, its substeps last time, and the runner probe's
  `resources.ndjson` samples.

## What it reads

The runner's run directory, `<runnerRoot>/<runId>/` — files the runner
already writes:

| File                                                                                                      | Used for                                                                                                                |
| --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `journal.ndjson`                                                                                          | steps started / completed / failed, waits for the machine, remote (GitHub) progress, retries, reused artifacts          |
| `snapshot.json`                                                                                           | version, target, `blocked` / `completed` / `cancelled`                                                                  |
| `worker-heartbeat.json`                                                                                   | liveness: rewritten every 10 s; 60 s of silence with the pid gone is a dead worker, 10 min of silence is "схоже, завис" |
| `agent-status.json`                                                                                       | an agent's note that it is repairing a failure: shown as "агент уже виправляє", not as a call for the owner             |
| `worker-exit.json`, `worker.log`                                                                          | why a worker stopped (from the preflight/supervisor work)                                                               |
| `preflight.json`                                                                                          | the first blocking preflight check, in the owner's words                                                                |
| journal: `unattended_ready`, `attention_needed`, `substep_*`, `step_retry`, `remote_*`, `artifact_reused` | the verdict, warnings, step shapes, retries                                                                             |

The run shown is the one with the newest journal or heartbeat among the
configured roots, plus the pointers `<root>/current-release.json` `{runId}` and
`~/Library/Application Support/Soty/release-current.json` `{runDirectory}`.
Roots: `SOTY_RELEASE_MONITOR_ROOTS` (colon-separated), else
`defaults write com.soty.release-monitor roots -array <path>…`, else
`~/RiderProjects/AffSupport/release/automation` and
`/Volumes/LaCie/DevData/Soty/Worktrees/*/release/automation`.

## The estimate

Each step's expected duration is its typical value from releases 1.6.0–1.8.1
(`Sources/ReleaseStatusCore/Steps.swift`), replaced by the median of the
machine's own earlier runs once there are at least five. Steps that reused an
artifact or adopted a running GitHub build are left out of that history. The
time left is what the running step still needs plus every step after it; a
Windows build dispatched early runs beside the local steps and costs only what
it still needs once they are done. Waiting for the machine is shown as its own
state, not folded into the estimate.

## Build, check, install

```sh
# Build (through the machine lock, like every build)
/Volumes/LaCie/DevData/Soty/perf-team/heavy.sh tools/release-monitor/build.sh
# Unit tests of the status logic
/Volumes/LaCie/DevData/Soty/perf-team/heavy.sh zsh -c 'cd tools/release-monitor && swift test'

# Check it against real journals, no GUI needed
B=".build/release/SotyReleaseMonitor"
$B --status                                   # the current run, as the panel words it
$B --status --run <runDir> --at 2026-12-07T13:30:00Z
$B --replay <runDir>                          # how the panel and notifications moved through a run
$B --render panel.png --run <runDir> --expand # the panel as a picture (dark; --light)

# Install for the current user, start at every login (LaunchAgent)
tools/release-monitor/install.sh
tools/release-monitor/install.sh --remove
```

SwiftPM only, no Xcode project; the app is signed ad hoc. The first launch asks
for permission to post notifications and, for runs on an external disk, to read
removable volumes.

## Inside FocusBar

The owner keeps a day timer of their own in the menu bar, FocusBar, and the
release card lives there too: a second card under the FocusBar widget, in its
look (font sizes, radius, material, the track with its knob, the «Далі» chip),
shown only while a release runs and for half an hour after it ends. With no
release FocusBar is unchanged — its own views are not touched.

- `focusbar/ReleaseCard.swift` — the card, the watcher (polls every 5 s off
  the main thread, posts the same notices as this app) and
  `FocusBar --render-release` for pictures.
- `focusbar/sync.sh <FocusBar-Source>` — writes the core into FocusBar as one
  generated file, `Sources/ReleaseStatusCore/ReleaseStatusCore.swift`, copies
  the card, and once adds the target to `Package.swift` and two hooks to
  `main.swift`. Copies, not symlinks, so FocusBar builds without this disk.
  Run it again after changing the core.

FocusBar keeps its day in `~/Library/Application Support/FocusBar/state.json`
(written every 15 s and on quit, resumed on the same day), so restarting it
for a new build keeps the day timer.
