# Agent guide

Instructions for coding agents working in this repository. Claude Code loads
[`CLAUDE.md`](CLAUDE.md) by name and nothing else; that file is a pointer back
to this one, so the two must not drift — anything that belongs to a subject
below belongs _here_, not there.

## Task complexity screening and model choice

Before detailed planning for a non-trivial programming task, do a brief
complexity screen: identify likely code areas, dependencies, uncertainty,
failure impact, and whether the work crosses subsystem or platform boundaries.
For a small, well-scoped change, proceed with the current efficient model. If
the screen finds broad architectural work, unclear requirements, security or
data-integrity risk, complex recovery/concurrency, or several interacting
subsystems, tell the user early that a stronger reasoning model is advisable
and why, before spending effort on a detailed plan. Keep this screening short;
do not invoke an expensive model just to classify routine questions. The agent
cannot switch the active model unless the runtime provides that capability, so
state the recommendation rather than implying an automatic handoff occurred.

## Soty Analytics

When the user asks about statistics, analytics, users, or usage of Soty —
**do not ask them to open Supabase and click around, and do not write ad-hoc
SQL by hand.** Use the local, read-only analytics CLI instead.

Workflow:

1. Pick the analytics command that matches the question (table below).
2. Run it with `--json` so you get stable machine-readable output.
3. Read the JSON and answer the user in plain language with the numbers.

The CLI is read-only by construction (dedicated SELECT-only Postgres role, forced
read-only transactions, and a SQL guard that refuses anything but `SELECT`). It
cannot and must not modify production data. Never try to make it write.

### Commands

```bash
npm run analytics -- overview   [--period today|7d|30d|90d|all] [--json]
npm run analytics -- compressor [--period ... | --days N] [--json]
npm run analytics -- users      [--period ...] [--limit N] [--json]
npm run analytics -- top-users  [--by compressions|activity] [--period ...] [--json]
npm run analytics -- user <email> [--json]
npm run analytics -- tools      [--period ...] [--json]
npm run analytics -- events     [--period ...] [--json]
npm run analytics -- funnel     [--period ...] [--json]
npm run analytics -- onboarding [--period ...] [--json]
npm run analytics -- updates    [--period ...] [--json]
npm run analytics -- errors     [--period ...] [--limit N] [--json]
npm run analytics -- friction   [--period ...] [--json]
npm run analytics -- features   [--period ...] [--json]
npm run analytics -- journey <email> [--period ... (default 30d)] [--limit N] [--json]
npm run analytics -- run <uuid> [--json]
npm run analytics -- inspect <flow_id|run_id|attempt_id> [--json]
npm run analytics -- diagnose <error-fingerprint> [--json]
npm run analytics -- cohorts [--cohort-by local-app-version|platform|web-build|agent-architecture] [--json]
npm run analytics -- retention  [--period ...] [--json]
npm run analytics -- team-workspace [--period ...] [--json]
npm run analytics -- sync <team-id|owner-email> [--limit N] [--json]
npm run analytics -- global-images [--image <uuid>] [--at-least 5000] [--sort id|uses] [--cleanup] [--json]
npm run analytics -- catalog-trends [user-email|user-id] [--period ...] [--as-of <iso>] [--limit N] [--html <path>] [--json]
npm run analytics -- ai-usage   [--period ...] [--as-of <iso>] [--json]
npm run analytics -- actions    [--period ...] [--as-of <iso>] [--json]
npm run analytics -- connection [--period ...] [--json]
npm run analytics -- navigation [--period ...] [--limit N] [--json]
npm run analytics -- audit      [--period ...] [--as-of <iso>] [--write] [--json]
npm run analytics -- investigate <email|installation_id|run_id|flow_id|attempt_id> [--period ... (default 30d)] [--as-of <iso>] [--json]
npm run analytics -- journal <email|installation_id|agent_instance_id> [--period ... (default 30d)] [--as-of <iso>] [--limit N] [--json]
npm run analytics -- startup <local-native-startup.json> [--period ...] [--as-of <iso>] [--json]
npm run analytics -- vady       [--approved] [--status new|approved|later|in_progress|fixed|ignored] [--id <uuid>] [--json]
```

Default period is `7d`. `--days N` gives a rolling N-day window and overrides
`--period`. `--as-of <iso>` (any command) pins the window's end so a repeated
analysis reads the same rows; `period.as_of` is echoed. Every JSON response is
`{ ok, command, generated_at, period, data }` (or `{ ok: false, command, error }`
on failure). Aggregating commands carry `data.delivery_lag_ms` (`created_at −
occurred_at`, p50/p95). A signal shaped `{ "status": "unsupported_by_producer" }`
means no client emits that event today — treat it as unknown, never as zero.

### Which command answers which question

| User asks (any language)                                              | Command                                                                                              |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| How many videos compressed today / 7d / all time?                     | `compressor --period today` / `--days 7` / `--period all` → `data.total_videos_compressed`           |
| How many `compression_completed`?                                     | `compressor` → `data.compression_completed` (or `events`)                                            |
| How many unique users used the compressor?                            | `compressor` → `data.unique_users`                                                                   |
| How many `compression_started` never completed?                       | `compressor` → `data.started_without_completion`                                                     |
| Who is the most active user? / top 10 users?                          | `top-users --by activity` or `--by compressions`                                                     |
| What did user@example.com do? / their compression count?              | `user user@example.com`                                                                              |
| New users this week? Active users day/7d/30d?                         | `overview --period 7d` / `users --period 30d`                                                        |
| Most popular locale / platform / app_version?                         | `overview` → `data.top_locales` / `top_platforms` / `top_app_versions`                               |
| Which tools are used most?                                            | `tools`                                                                                              |
| Event breakdown / counts by event_name?                               | `events`                                                                                             |
| Conversion funnel of the compressor?                                  | `funnel`                                                                                             |
| General product health for a period?                                  | `overview`                                                                                           |
| Why could a user not complete a task?                                 | `journey <email>`, then `inspect <id>`, `run <uuid>` or `diagnose <fingerprint>`                     |
| Що сталося з цією операцією? / What happened to this run?             | `inspect <flow_id\|run_id\|attempt_id>` → `data.stages`, `data.terminal`, `data.last_proven_stage`   |
| Де сліпі зони аналітики? / Where are the blind spots?                 | `audit --period 30d --json` → `data.capabilities[].status`, `data.findings`, `data.delivery`         |
| Are users stuck installing, pairing, or updating?                     | `onboarding`, `updates`, and `friction`                                                              |
| Is one build or platform less reliable?                               | `cohorts --cohort-by local-app-version                                                               | platform | web-build`and`errors` |
| Which features are seen but not learned?                              | `features`                                                                                           |
| Team pilot onboarding/find/weekly activation health?                  | `team-workspace` → `data.sc001` / `data.sc005` / four separate `data.sc009.windows`                  |
| Team storage: connections, index completions, attention?              | `team-workspace` → `data.storage` (011 storage events, aggregate only)                               |
| Why does a user's Soty link drop / not reconnect?                     | `connection` (losses, recovery p50/p95, reasons, coverage), then `journey <email>`                   |
| Що не так у user@x? / What is wrong for this user?                    | `investigate <email> --json` → `data.findings` (fact / hypothesis / insufficient, `code_locations`)  |
| Що записав агент на комп'ютері користувача?                           | `journal <email\|installation_id\|agent_instance_id> --json` → `data.records`                        |
| Які вади знайшов детектор? Що сказано фіксити?                        | `vady --json` → `data.findings`, `data.detector`; `vady --approved --json`; `vady --id <uuid>`       |
| Пул відео для хвоста перескладання і чим зроблено хвіст               | `tail-videos --json` → `data.pool.summary`, `data.runs.summary`, `data.blind_spots`                  |
| Що з оплатами: скільки, що зависло, історія одного рахунку            | `billing --json` → `data.summary`, `data.attention`; `billing <invoice-id> --json` → `data.journal`  |
| Що з виплатами за рефералку: чекають, чи дійшло в Telegram, коди      | `billing --json` → `data.referral` (`requests`, `waiting`, `totals`)                                 |
| Звідки прийшли акаунти (код, ref, src, напряму) і скільки мають тариф | `acquisition --json` → `data.by_source`, `data.total_with_plan`, `data.blind_spots`                  |
| Які дії над файлами й папками обирають і звідки?                      | `actions --json` → `data.by_action`, `data.by_surface`, `data.by_action_surface`, `data.blind_spots` |

### Vady — the detector of silent failures

`npm run analytics -- vady --json` shows what the detector in the database found (a pass every 10 minutes, `private.vady_run_checks`; findings the detector no longer sees are removed 14 days after they cleared, and one that returns after that is a new finding): each finding is a class and a cause with its subjects (`catalog:<id>` …), counts, status and `notify_reason` (who is still to be told). `data.detector` is the last pass — when `silent` is true the list is stale, not clean; `status: "unsupported"` means the database has no detector, never «nothing wrong». `--approved` is what the owner told agents to fix, `--status <s>` one status (cleared findings included), `--id <uuid>` one finding with every subject and its journal. The command only reads; a status changes through `private.vady_set_status` (the owner from any to any; an agent only approved → in_progress → fixed with a commit, and `VADY_STATUS_CHANGED` when the owner changed his mind). A new check is one SQL function `private.vady_check_<name>()` and one row in `private.vady_classes` — the contract is at the top of `supabase/migrations/20261231920000_vady_foundation.sql`.

### Global white-image pool

Use `npm run analytics -- global-images --json` for confirmed catalog+image uses, issued URL slots and the informational5000 threshold. Use `--cleanup` for the immutable T0/deadline and retained/deleted/unknown/external-untouched status. Counters are exact decimal strings; they are not ad impressions. `--as-of` cannot reconstruct historical mutable counters. No reporting command activates or cleans the pool.

### A person's own agent (MCP access keys)

For what somebody's Claude or Codex did in Soty through an access key, why it was refused, or whether a key was ever used, run `npm run analytics -- agent-access <email|access-id|call-id> --json`; without a subject it gives keys, tools, refusals by code and clients for the period. Arguments, names and answers are never stored. A request with an unknown key and a call over the rate limit leave no row. The server is `supabase/functions/mcp`; what a key may reach is the table `private.agent_access_functions`.

### Claude usage and transcript translation (063)

For the launch assistant and credits (064), use `npm run analytics -- assistant <command-id> --json` for one command (status, reason code, model calls with tokens and cost, the credit debit/refund, the month hold) or `assistant --period 7d --json` for refusals by code and credits by feature. Messages, plans, cards and links are never read. The AI budget itself (limit, grants, pilot spaces, the assistant switch) is the admin tab «AI-бюджет», backed by `public.admin_ai_*` functions that check `is_admin()`.

For what calling Claude costs, how many translations ran, refusals, failures and who spends the daily allowance, use `npm run analytics -- ai-usage --period 7d --json`. Cost is computed by the function from token counts and the published price list (the Claude Console invoice is the authority). Users are opaque ids; no transcript, translation or fingerprint is read. A refusal (`TRANSLATION_REFUSED`) is a content decision of both models, not a code fault; check that the prompt in `supabase/functions/transcript-translate/translate.ts` still describes the job truthfully before changing anything. The daily limit is a row in `private.ai_feature_allowances` (units are characters; 900 = one minute), changed by SQL, never by a release.

### Catalog schedule trends

For schedule popularity, how users change daily/hourly/weekly/custom intervals, or visual trends, use `npm run analytics -- catalog-trends --period 7d --html /tmp/catalog-trends.html --json`. An optional user email or ID scopes the report. Return the local report link and explain the observation start and any truncated detail. Server journal baselines are observed current settings, never reconstructed historical choices. Current catalog counts, confirmed selection counts and distinct actors have different denominators. Unknown actors and missing capture remain explicit. Do not write ad-hoc SQL or deploy migrations to production to answer a report request.

### Examples

- "Скільки відео стиснули за останні 7 днів?" →
  `npm run analytics -- compressor --days 7 --json` → report `data.total_videos_compressed`.
- "Хто найактивніший?" →
  `npm run analytics -- top-users --by activity --period 30d --json` → name the top row.
- "Що робив user@example.com?" →
  `npm run analytics -- user user@example.com --json` → summarize sessions, compressions, recent events.

If the CLI reports `ANALYTICS_DATABASE_URL is not set`, tell the user to follow
the one-time setup in `docs/ANALYTICS_CLI.md`; do not fall back to manual Supabase.

Do not change production data during analytics queries.

### Розслідування проблеми користувача і виправлення

When the owner reports a user's problem ("у user@x не працює транскрибація"),
do not ask where to look. Run this loop yourself:

1. **One command.** `npm run analytics -- investigate <email> --json` (or an
   `installation_id`, `run_id`, `flow_id`, `attempt_id`; default `--period 30d`).
   It reads events and the agent journal the web forwarded, and returns
   `subject`, `environment`, `sessions`, `operations` (failed / unfinished /
   cancelled runs with their stage chain, terminal, code and fingerprint),
   `link`, `errors`, `journal_around_failures` (±2 min), `sync`, `coverage`
   (blind spots) and ranked `findings`. The output never contains the email.
2. **Read the findings in order.** A `fact` is proven by the cited evidence
   (`event:…`, `run:…`, `journal:<agent_instance_id>:<seq>`). A `hypothesis`
   is a likely cause (a failure without a code next to a journal record, a
   stale agent) — confirm it before acting on it. `insufficient` means the
   data cannot answer: name the blind spot from `data.coverage.blind_spots`
   to the owner instead of guessing, and add the missing signal (a code, an
   event, a journal record) as a task.
3. **Open the code.** Every finding carries `code_locations` from
   `scripts/analytics/code-map.ts`: the files where that fingerprint
   originates (agent) and is surfaced (web), and one sentence on what to check
   first. `journal <id>` and `inspect <run_id>` give the full detail.
4. **Reproduce with a failing test** in `tests/` (the agent's queue or route,
   or the web mapping), using the stage and code from the finding.
5. **Fix**, then keep the regression green (single-worker vitest on the
   touched tests; `npm run verify` before committing).
6. **After the release, confirm the effect** with
   `investigate <email> --as-of <after-release instant>` and
   `audit --as-of …`: the fact must be gone and no new `unknown` code appear.

Never write to production while investigating: the CLI is read-only, and the
fix ships through a release like any other change. A new failure code goes
into the closed list in `packages/shared/src/types.ts` _and_ into the code map
(`tests/analytics-code-map.test.ts` fails otherwise).

### Фіксимо вади

Vady («Вади») is the detector of silent failures in the database. When the owner
says «**фіксимо вади**», any session may take the work; what he has not approved
(the «Фіксити» button) nobody takes. Do not ask which findings — read them:

1. `npm run analytics -- vady --approved --json` — only what the owner told to
   fix, each with its report. An empty list means there is nothing to do; a
   `silent` detector or `unsupported` means the list proves nothing — say so.
2. `npm run vady -- take <id>` before touching code. Exit code 2 means somebody
   else has it or the owner changed his mind: leave it alone.
3. Reproduce with a failing test and fix, as for any user problem above.
4. `npm run vady -- check <id>` **before every commit and again before a next
   release**. Exit code 2 («Стоп») means the status moved (Пізніше / Ігнор /
   somebody else): stop, do not commit or release, and say so in your report.
5. `npm run vady -- fixed <id> --sha <commit> [--note "…"]` once the fix is
   committed. If the finding comes back, the owner is told «знову після <sha>».

Taking and fixing a finding is not leave to release: next and production only on
the owner's word, by the release rules below.

The owner's Telegram card follows these steps by itself: «✅ Фіксимо» when he
presses the button, «🛠 У роботі» after `take`, «✔️ Виправлено» after `fixed`
(also when the status is changed in the admin page). The card's «Звіт» button
sends the report into the chat. Nothing in the flow above depends on it, and a
failed edit never fails `take` or `fixed`.

The coordinator is told the moment «Фіксити» is pressed by the local daemon
`scripts/vady-listen.mjs` (launchd; `LISTEN`, no polling; install notes in
`docs/ANALYTICS_CLI.md`, «vady-listen»). It only reads and announces; a session
that is told «фіксимо вади» still starts from step 1, and does not wait for it.

The agent's token is made once per computer with `npm run vady -- token`; it
prints only the sha256, which goes into `private.vady_settings`. The token file
is never read aloud, copied or committed.

## Analytics coverage for every feature

Every new feature and every changed user journey MUST include analytics and
diagnostic coverage as part of its specification, implementation, and acceptance
criteria. Follow the platform requirements in
[`specs/031-platform-autoanalytics/spec.md`](specs/031-platform-autoanalytics/spec.md).
The consumer is an agent: it must be able to explain what the user attempted,
where the operation stopped, why, and whether the result actually reached the
user, without the product owner opening an analytics dashboard.

- Define the expected stages, correlated flow/operation/attempt identifiers,
  success and partial outcomes, failures, cancellation, interruption, and recovery.
  Include background work and dependencies where applicable.
- Reuse the typed analytics seams and read-only CLI. Add or extend diagnostic
  queries when existing commands cannot explain the feature's outcomes.
- Verify the complete path from signal production to agent-readable diagnosis,
  including missing or delayed signals. An emitted event alone is not proof of
  coverage; unknown causes and blind spots must remain explicit.
- Keep collection bounded and privacy-safe: never collect user content, secrets,
  raw paths, credentials, or provider payloads to improve diagnosis.
- Update the capability coverage inventory and include relevant regression
  scenarios. A feature is not production-ready while a critical journey lacks
  verified diagnostic coverage. Document genuinely unobservable stages and the
  safe fallback evidence needed rather than claiming complete coverage.

## Adding to the Studio

[`docs/STUDIO.md`](docs/STUDIO.md) says how the Studio is layered, how a tool or a paid AI
step is added to it, and what costs frames there. A tool stands on `apps/web/src/studio/`,
never the other way round (`tests/studio-layers.test.ts`).

## Changing what the product looks like

Two documents, in this order. [`docs/DESIGN.md`](docs/DESIGN.md) is the
product's own rule book — the icon size, the picto group, the inline field,
the token layer and the component inventory. It wins any disagreement.
[`docs/DESIGN-PRINCIPLES.md`](docs/DESIGN-PRINCIPLES.md) is the general craft
reference behind it: why a transition is 200ms and not 600, why a menu opened
fifty times an hour does not animate at all.

In practice: take the component from `apps/web/src/components/ui/` rather than
writing a new one, and name a token from `apps/web/src/styles/tokens.css`
rather than a value. The inventory is built on HeroUI v3 (React Aria +
Tailwind v4) and is themed _from_ the token layer, so the library wears Soty's
skin rather than the other way round; new style is written as utilities against
that token-derived theme. `node scripts/check-design-tokens.mjs` fails on a raw
colour, duration, radius or font size outside the token file, and on a
transition of a property that forces layout;
`node scripts/check-tailwind-classes.mjs` is the same fence for utilities and
fails on an arbitrary value (`bg-[#fff]`, `rounded-[10px]`) or a palette step
that is not one of the seven Soty roles. Both run inside `npm run verify`. In a
dev build the route `/design` shows every component and variant side by side.

## Verifying a change

```bash
npm run verify           # static gates and the suite — about a minute
npm run verify:release   # adds the builds, release contracts and database tests
```

`npm run test:db` uses `scripts/test-db-isolated.mjs`: it takes only schema and
role definitions from the running local Supabase container, starts a disposable
PostgreSQL container on loopback, replays the complete application migration chain,
runs pgTAP and removes that container and its volumes. It copies no application
rows, credentials or role passwords and disables scheduled job execution. The
existing local database and cluster roles are unchanged. A local Supabase stack
must be running, as in CI; no remote database URL is accepted by this runner.

Both run every gate through `scripts/verify-all.mjs` and report one
machine-readable result, written to `verification-result.json` whichever form
ran. The two forms differ **only** in which gates run, never in how a result is
reported — there is one code path, and `--form` chooses a list. Success prints
at most twenty lines; a failure prints at most a hundred, naming the gate and
quoting the tool's own words rather than a paraphrase of them.

The same command runs in CI (`.github/workflows/verify.yml`) on every pull
request, across macOS, Windows and Linux — so a green run locally and a green
run there mean the same thing. `--gates=<group>` runs one phase group, which is
how the CI jobs split the work.

A gate that hangs fails rather than holding the command open, and each carries
its own timeout.

### Checking a branch in the cloud

```bash
npm run check:cloud                       # or: -- --base origin/<line>
```

Commit, then run this instead of tests and types on the owner's Mac. It checks
the commit on GitHub's Linux runners: the tests related to what the branch
changed, all types, and the format and lint of the changed files. It waits,
prints the failures and exits with the verdict; `-- --no-wait` prints only the
link. The base is the branch's upstream; when that is the branch itself, name
the line with `--base`. It pushes to a temporary `cloud-check/…` branch and
deletes it after the run, so your own branch does not move.

Related means: tests that import a changed file through any chain, name its path,
or list its folder. A change to `package.json` or the test setup runs the whole
suite. It is a quick answer, not the verdict: macOS and Windows run only in
`verify.yml`, on the pull request of the line.

## Creating a worktree

Never symlink `node_modules` to another worktree: `@video-compressor/*` then
resolves into that other checkout, and tsc, vitest and the builds check its
`packages/shared` instead of yours. Create worktrees with

    node scripts/worktree-new.mjs <path> <branch> [--from <ref>] [--dry-run]

It runs `git worktree add`, APFS-clones `node_modules` from a worktree with a
byte-identical `package-lock.json` (no `npm ci`), and rewrites the workspace
links to point inside the new tree. `--repair <worktree>` fixes an existing
one. The clones go through `heavy.sh` (or `$SOTY_HEAVY_SH`) when it exists, with a warning and a direct `cp` otherwise. `scripts/lib/assert-own-node-modules.mjs` fails fast on a foreign
`node_modules` in `verify`, `beta:up`, the release preflight and `heavy.sh`;
bypass a false alarm only with `SOTY_SKIP_NM_GUARD=1` and a non-empty
`SOTY_SKIP_NM_GUARD_REASON` (`HEAVY_SKIP_NM_GUARD[_REASON]` for `heavy.sh`);
without a reason it is refused, and every use is logged to
`perf-team/nm-guard-bypass.log`.

## Soty development builds

When the user asks for a dev build, test build, or installable build without
touching production, run:

```bash
npm run package:dev:dmg
```

Do not edit the production version or stable manifest, create Git tags or GitHub
Releases, push Supabase migrations, or deploy Cloudflare. Return the generated
path under `release/dev/`. The build is isolated as Soty Dev on port 43130
with local dev auth and analytics disabled. If packaging reports that Soty Dev
is busy, do not kill it; tell the user to finish the active work first.

### Intel implementation worktree (049)

Target-aware macOS source commands accept `--arch=arm64|x64`; composite dev/production wrappers validate and forward the flag to each packager. No argument retains ARM paths. Intel outputs are separate `x64/` subdirectories under the existing release/dev/beta roots. Cross-builds require approved target engines and an exact-revision target Chromium source. Packaging never stops a running dev/beta app. Owner-ratified `intel-user-feedback-v1` permits Intel release qualification without physical Intel or native Intel beta tests: schema-3 static evidence leaves runtime/hardware unverified for first-user feedback. Applicable Apple trust and required automated release gates remain mandatory. New full candidates require ARM Mac, Intel Mac and Windows; both Mac sealed source/config/web proofs and Windows hosted installer evidence are aggregated by the existing runner. Mini releases retain the complete signed-channel baseline. Bounded native startup fallback is available through diagnostics and `analytics startup <file> --json`. Native runtime cohorts use `analytics cohorts --cohort-by agent-architecture --json`. Buckets describe observed runtime and preserve platform/build; physical hardware remains unknown and a Mac x64 runtime may be translated. Keep Windows x64 separate. Intel needs its own exact-source/config/bytes static qualification; never reuse ARM evidence or label static inspection native success. Production still requires its normal explicit authorisation. See `specs/049-macos-intel-support/release-policy.md`.

## Soty beta staging environment

Beta is not the same thing as a dev build, and the difference matters. **Soty Dev**
is for working on the app: it fakes sign-in (`VITE_LOCAL_DEV_AUTH=true`) and
leaves the entitlement gate unenforced. **Beta** is for verifying the app before
release: it authenticates for real against a local Supabase stack and enforces
the entitlement gate with its own keypair. Never copy the dev script's auth flag
into anything beta — it would silently make the environment useless for the one
job it exists to do.

```bash
npm run beta:doctor   # prerequisites + isolation, all problems in one pass
npm run beta:up       # local stack + agent (43140) + web (5175), loopback only
npm run beta:down
npm run beta:reset    # clean baseline + fixtures; refuses a non-local target
npm run beta:package  # packaged beta build; refuses production side effects
npm run beta:verify   # packaged smoke; writes the promotion record on success
```

Beta never writes `stable.json`, never creates a tag, and never touches
production versions, migrations, or Cloudflare. Nothing reaches production
without a packaged-beta verification record for that exact commit — the
promotion gate is chained into `deploy:web*` and `package:mac`.

Invitations are **not** delivered in beta: they bypass the local mail catcher
and would reach real recipients, so no delivery credential may be configured and
the invitation link is surfaced in the UI instead. Full details in `docs/BETA.md`.

## Soty web-only mini releases

Feature 043's owner-selected MVP reuses the trusted local release workflow:

```bash
npm run release:web -- --check        # read-only eligibility; no builds or publication
npm run beta:verify:web               # exact new web + unchanged sealed packaged beta
npm run release:web -- --deploy       # explicit production action, existing activation gates
npm run release:web -- --report       # read-only last local outcome
npm run release:web -- --reconcile    # read-only provider readback after an unknown upload
```

The separate web proof does not replace or relabel the full packaged-beta record.
The candidate must be clean and contained in beta; agent/shared/config/dependency,
function and unknown changes are refused. DB changes require the narrow explicit
phase below. Both bundles/configurations, historical
package seal, target and unchanged live signed channel are bound to the proof.
Default full packaging/promotion still requires its exact-SHA record. Old beta
packages without package-time payload provenance need one-time normal beta
preparation and verification; the mini command must never build an installer.

Publish only the verified snapshot; recovery must retain the current signed
agent channel and correct binding and record the new deployed state. Inspect
partial/unknown outcomes before retry; no automatic rollback or stale-lock removal.
Only one heavy child at a time, nice 15, one test worker, bounded memory/thread pools
and measured headroom checks. Never stop somebody else's app or verification.
Broader DB/functions, semantic shared exceptions, universal runner changes and
dedicated OS/PF/TLS isolation remain deferred. Implementation does not authorize production.

The owner-approved DB mini phase admits only nullable builtin columns without
defaults/constraints and plain nonunique btree indexes on safe builtin scalar
columns of ordinary `public` tables. PostgreSQL 17+ is required. Unknown SQL,
hooks/ledger shape, functions/RLS, data writes, partitions/inheritance and custom
types/collations/opclasses block. Use a dedicated `SOTY_MINI_DATABASE_URL`; never
analytics credentials or credential-bearing arguments/artifacts.

```bash
npm run release:web -- --plan-db
npm run beta:verify:web -- --backend-plan="/absolute/path/from-plan.json"
npm run release:web -- --deploy --backend-plan="/absolute/path/from-plan.json"
npm run release:web -- --reconcile-db
```

Planning and verification never write production. Verification uses pinned
Supabase CLI 2.117 in an owned one-CPU/512-MiB disposable container with schema/role
definitions only, no application rows/passwords: official A must equal mini A and
the next full CLI B must succeed. Real beta must already match the exact planned
after-schema through canonical beta preparation; mini never resets/migrates the
running beta stack. Exact before/after source/target proof and real browser plus
unchanged sealed packaged-agent acceptance remain required. No native rebuild or
agent version change occurs. Explicit production activation atomically commits
the approved DDL batch and official ledger tuples before verified web upload.
Until a full agent release absorbs the baseline, later pure web fixes still need
a fresh DB draft/`--backend-plan`; zero pending migrations adopt the exact already
applied state read-only, without empty apply or history replay.
Unknown DB outcomes block every web/backend writer until read-only reconciliation
proves committed/aborted. Never replay uncertain SQL, delete evidence, run down
migrations or automatically roll back. Critical beta checks and missing diagnostic
coverage must be recorded; bounded local CLI reports do not prove user success.

## Soty release channel: next → promote → rollback (051)

Every release now lands on **https://next.soty.pp.ua** first (the `next` branch
alias of the production Pages project, on production data). `deploy:web` and
`release:web -- --deploy` publish there; production changes only through
`npm run release:channel -- promote --confirm` (the exact archived bytes the
owner tested, including the signed `stable.json`) and
`release:channel -- rollback --confirm` (the previous promoted bytes, agent
channel included). Never deploy to production with wrangler directly. Run
`release:channel -- status` before and after. Migrations after the baseline in
`scripts/check-migrations-additive.mjs` may only add (gated in `verify-all`);
a deliberate removal starts with `-- soty:cleanup` and goes through the
workspace cutover. Owner-facing guide: `docs/RELEASE-CHANNEL.md`; spec:
`specs/051-release-preview-rollback/`.

## Soty production releases

The deterministic runner is additive to this runbook, never a bypass. Use
`npm run release -- preflight|start|status|resume|cancel|report` only with an
explicit validated intent. Production requires G0 ratification and sandbox
acceptance evidence.

For an actual production release, read and follow the canonical runbook in
`docs/PRODUCTION.md`; do not substitute commands, skip gates, or use manual
artifacts. On failure, fix and repeat the affected gate only.

- A release begins with a `release: prepare X.Y.Z` commit: the version is frozen
  in the source and the runner does not raise it. The release SHA must be
  contained in `beta` with a clean packaged beta verification; when `main` has
  moved on to work that is not shipping, cut a `release/X.Y.Z` branch and put
  `beta` on it. Heavy local commands run one at a time via `nice -n 15`.
- The runner dispatches Windows once, on its own, the moment the release starts
  (`publish=false`), and watches that run beside the local steps; it adopts a run
  already under way rather than starting a second. `publish` attaches the
  installer that run built and smoke-tested, after checking its bytes against
  the run's own evidence -- there is no second workflow. The old publishing run
  (`publish=true`) remains only as the fallback when no tested build can be
  found, and `SOTY_RELEASE_WINDOWS_PUBLISH=workflow` forces it. Never use
  `gh run watch` or rapid log polling.
- A release has two phases. Everything that has ever failed for a knowable
  reason runs first -- environment, gates, the hosted suite and Windows build,
  the signing inputs, the packaged beta -- and ends with `unattended_ready` in
  the journal; before that any stop is `attention_needed`. What follows
  (`macos_package` onward) retries its own network and busy-resource failures
  (`step_retry`), a bounded number of times, and only for steps that change
  nothing outside this machine.
- A failed step is resumed by running `start` again with the same intent: the
  journal says what is done and the kept worktree still holds the artifacts. A
  new `sourceSha` needs a new `runId`.
- A fix outside the product's code is a resume of the same `runId`, not a new
  release. The runner takes the code of its steps from the checkout it is run
  from, not from the release commit, so a repaired runner script, environment,
  key or dependency needs no new commit: fix it and run `start` again. A new
  commit -- and with it a new run, a new hosted suite and a new Mac package --
  is for a change to what ships or to what the suite checks, and for nothing
  else. The source revision is compiled into the Mac package, so a package is
  never carried from one commit to another.
- The Mac apps are built on GitHub (`release-macos.yml`, arm64 and x64 side by
  side), started with the release like the Windows build, and GitHub is given no
  secret: the hosted build signs ad-hoc and makes no disk image. `macos_package`
  collects the apps, checks their bytes against the run's proof, and finishes
  them on this machine, where the Developer ID and the notary profile already
  are: it signs over them, has Apple notarize them and staples the tickets
  (`scripts/finish-mac-package.sh`), makes the disk images
  (`scripts/package-dmg.sh`) and asks Gatekeeper. Only then are they where
  `publish` looks, and the journal names both the built bytes and the shipped
  ones (`macos_packaged`). In such a run `unattended_ready` waits for the
  hosted build as well as for Windows -- it is said once `windows_smoke` is
  collected and the hosted build's sealed proof has been checked -- and the
  signing follows it: a stop there is `attention_needed` with `phase: 2`, and a
  failure of Apple's network (timestamp, notary upload) is retried like any
  other transient one. Signing on GitHub instead (`trust=developer-id`) is an
  optional path the runner never asks for and no run has proved; the GitHub
  Environment `release` holds no secret, and if it ever does they are set up by
  the owner with `scripts/release-cloud-secrets.sh` -- never by an agent. The
  release manifest key and the updater seed stay on the release machine and are
  never given to GitHub: do not add them to a workflow.
- `SOTY_RELEASE_MACOS_BUILD=local` also builds the Mac apps on this machine:
  once for both targets (`npm run package:mac:prepare` leaves a stamp
  the packagers verify), starting the Intel target while Apple notarizes the
  ARM one; `SOTY_RELEASE_MACOS_SERIAL=1` restores one target after the other.
- The hosted Mac apps are worked on away from the release folder. A release
  checkout lies on the external disk, which spins, and finishing an app goes
  over its 3 500 files many times. `macos_package` therefore unpacks, signs
  and stages each app in `/private/tmp/soty-mac-<run>-…` on the internal disk
  (`scripts/lib/release/mac-scratch.mjs`) and writes only what ships --
  archive, image, digests, `signing.json` -- to `release/`. A target takes its
  place only while the internal disk has room for its app and its image
  together (0.9 GB) and 3 GB to spare; otherwise it is finished in `release/`,
  as before, and the journal says why (`macos_scratch` with `where: 'release'`).
  The disk image is then made beside the app (`part: 'image'` in the same
  event). The disk is asked once more when the image is about to be made, but
  only for a floor: 0.25 GB for the image and 2 GB left alone, because room
  that went elsewhere since the start -- the system's swap grows there a
  gigabyte at a time -- is no reason to image on the slow disk. Under the floor
  the image is made in `release/` and the journal says why; the release goes
  on. A target that finds no room while the other one's app lies there waits
  for that room (`macos_scratch_waiting`), six minutes at most: the other gives
  its app back as soon as its image is made and with Apple -- from there on
  only the image is read -- and only after the archive in `release/` is found
  whole beside its digest again (`macos_scratch_app`, `released`). A target
  that would wait longer is finished in `release/`, and says so.
  `package-dmg.sh` brings an image made beside the app to `release/` whole:
  copied under another name, held to the digest of the one that was made, then
  renamed. The place is removed
  when the step ends, however it ends, and a run removes one that a dead run
  left behind (`macos_scratch_cleared`). So do not look for `release/Soty.app`
  after such a step: the sealed archive holds the app. A resumed run does the
  same. `SOTY_RELEASE_MAC_SCRATCH=off` keeps everything in `release/`.
- A release that plans the native updater has it qualified beside itself.
  When start froze `deferred` for the updater, the step adapter gives
  `scripts/qualify/qualify-release.mjs run` twice and waits for neither
  (`scripts/lib/release/qualification-lane.mjs`): after the preflight, when
  only hosted Macs work, and when the last step has succeeded, with `--local`
  and `--packages`. Both run detached, without the release's lease, from the
  checkout the runner runs from -- the release's own worktree is removed when
  the release succeeds, so the second walk is handed its own copy of the two
  archives, the two images and the signed manifest. Its work lies beside the
  release's checkout, in `soty-qualification/<sourceSha>/` -- on the volume a
  release is given for its checkout, where the gigabytes fit and the copy of
  the packages is a clone; only the record goes to the runner's
  `native-update-qualification/`. The journal says `qualification_started`
  (`run`, `root`, `stateFile`, `pid`, `log`), `qualification_finished` while
  the worker still lives, and `qualification_skipped` with the reason; progress is
  `<root>/state.json`, which the command keeps. Nothing in it can stop a
  release: a walk that failed, or a record that was refused, is
  `attention_needed` with `QUALIFICATION_FAILED`, the release goes on, and
  promote refuses without the record as before.
- The disk image is made without Finder. The window it opens with -- where the
  app and Applications sit, the picture behind them -- is recorded once for
  each volume name in `packaging/macos/dmg-window/` and copied into the image,
  so `scripts/package-dmg.sh` attaches no image of its own and waits for no
  AppleEvent. The layout has one source, `window.applescript`. After changing
  it, run `zsh scripts/dmg-window.sh record` on a Mac with a screen: it asks
  Finder about an image Finder laid out and about one made from the recording,
  and keeps the recording only if Finder says the same of both. Until then
  `tests/release-dmg-window.test.ts` is red and images are laid out by Finder,
  as before. `SOTY_DMG_WINDOW=finder` asks for that way outright.
- Keep the production entitlement private key out of CI. Sign `stable.json`
  from the exact published GitHub assets. A manifest-only commit needs fresh
  exact-SHA beta verification, never rebuilt binaries.
- Never move tags, replace assets, change a fixed release version, or rebuild
  merely to diagnose monitoring. New tools ship with an agent release because
  `WEB_TOOL_REQUIREMENTS` is byte-checked against the signed manifest.

## Cross-platform agent code

Soty ships on macOS and Windows from one codebase. Every OS-specific mechanism —
data locations, executable names, archive handling, file-manager actions, process
suspension, name sanitization — lives in `apps/agent/src/platform/platform.ts`,
and nothing else under `apps/agent/src` may read `process.platform` or
`process.arch` (enforced by `no-restricted-syntax` in `eslint.config.mjs`; the
only other exception is `files/picker.ts`, the native-dialog implementation).

When a feature exists on one platform only, declare it as a capability rather
than branching: add the flag to `PlatformCapabilities`, map it in
`apps/agent/src/server/capabilities.ts`, and gate the route with
`hasCapability(...)` returning `501` and a stable machine code. The agent then
advertises only what the host can actually serve, and the web UI hides the rest.

## Local resource budget (power throttle)

Every heavy child process the agent spawns runs inside one shared CPU budget,
owned by `PowerGovernor` (`apps/agent/src/power/governor.ts`). The user sets a
single ceiling — 20–100% of the machine, default 100% — from the power control
in the web header, and it applies to **all** local tools at once rather than to
each separately.

**Adding a local tool.** Spawn through `apps/agent/src/power/spawn.ts`
(`spawnManaged` when you hold a governor, `spawnTracked` for a deep call site),
never `node:child_process` directly. `@typescript-eslint/no-restricted-imports`
in `eslint.config.mjs` enforces this; the allowlist is the platform and power
modules plus four files that spawn sub-second probes and native dialogs. A tool
that goes through the seam is inside the budget with no further work — that is
the whole point, because the twentieth spawn site is where a convention gets
forgotten.

**Never suspend a child yourself.** The governor duty-cycles managed children
(suspend/resume on a 200 ms period) to hold the limit, so a second suspender
would fight it and whichever resumed last would silently win. If you need a
child stopped for your own reason, take `governor.hold(child, reason)` and
release it. Before terminating a child — every cancel and shutdown path — call
`governor.resumeForTermination(child)`: `SIGTERM` is not delivered to a stopped
process, so skipping this turns a graceful stop into a `SIGKILL` and loses the
tool's output. The compressor queue's estimate-prioritization pause is the
worked example.

**Scale wall-clock deadlines.** Throttling deliberately makes work take longer.
Any real-time budget covering managed work must go through
`governor.scaleTimeout(ms)`, or a limit manufactures timeout failures whose
symptom points nowhere near the control that caused them. Already wired:
`landing-preview/renderer.ts`, `landing-preview/scanner.ts`,
`team-bridge/landing-gallery.ts`, and the queue's `SIGKILL` escalation.

**100% must mean "exactly as before".** At the maximum setting the budget yields
`null` for threads and priority, and `scaleTimeout` is the identity. Never
derive an "equivalent" value there: it would hand FFmpeg a `-threads` flag it has
never received and push whisper from `max(4, cores - 2)` to a full core count,
changing behaviour for every user who never opens the control.

**Windows.** `capabilities().processPause` is now true on win32, backed by a
resident PowerShell helper calling `NtSuspendProcess`/`NtResumeProcess`
(`apps/agent/src/platform/windows-suspend.ts`). It starts lazily on the first
suspend, so a machine that never throttles never spawns it.
