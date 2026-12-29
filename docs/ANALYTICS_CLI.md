# Soty Analytics CLI

A local, **read-only** command-line tool for querying Soty product analytics
directly from your terminal or coding agent. It exists so you (and the coding
agent in Rider) can answer questions like _"how many videos were compressed this
week?"_ without opening Supabase, clicking through filters, or writing SQL by
hand.

It is **developer-side tooling only**. It is never imported by the web app, never
shipped in any bundle, and holds no product logic — it only reads aggregates.

- No admin dashboard, no AI, no LLM, no chat, no UI. Just a CLI.
- Read-only by construction (see [Security](#security)).

## Quick start

```bash
# Human-readable tables (default)
npm run analytics -- overview
npm run analytics -- compressor --days 7
npm run analytics -- top-users --by compressions --period 30d
npm run analytics -- team-workspace --period all --json
npm run analytics -- user someone@example.com

# Machine-readable JSON (for the coding agent)
npm run analytics -- compressor --days 7 --json
```

Everything after `--` is passed to the CLI. Run `npm run analytics -- --help`
for the built-in reference.

## Commands

`npm run analytics -- database-performance --json` reads bounded SQL timing
statistics, current database waits, last-hour cron failures, aggregate platform
errors and HTTP route counts, and a current CPU/memory metric sample. It uses
the existing management credential in read-only mode. It returns routine names
and numeric aggregates, never SQL text, parameters, raw request paths or log
messages. Missing provider access remains `unavailable`. SQL counters are
cumulative, current activity is not a historical snapshot, and provider logs
and cron aggregates cover the last hour regardless of `--period`/`--as-of`.
Compare snapshots by `query_id`; do not treat a current healthy sample as proof
that the server was healthy during an earlier incident. Historical CPU/RAM and
browser-to-server queue time are not reconstructed by this command.

`npm run analytics -- database-retention --json` checks the seven-day history cleanup
jobs, expired-grant retention, reuse/expiry/tenant indexes, cumulative grant writes
and current Auth/REST health using read-only management metadata.
It does not scan application or grant tables; use it for post-deploy checks.

`npm run analytics -- database-tables --json` performs an on-demand read-only
management audit of exact counts in the largest non-grant tables, index sizes
and duplicates, age distributions and legacy Storage references. It scans these
tables; do not poll it frequently. See [the table audit](SUPABASE_TABLE_AUDIT.md).

`npm run analytics -- database-health --json` reports database relation sizes,
churn and connection counts without scanning private grant records when access
is absent. `--management` uses the existing Supabase release credentials in
read-only mode for grant purpose/expiry aggregates, cron and service health.
These are current snapshots, not historical `--period` results. Run on demand;
grant aggregation scans the table. See [the repair report](SUPABASE_HEALTH_REPAIR.md).

| Command                       | What it returns                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `overview`                    | Users (total/new/active), sessions, events, tool opens, batches, videos, and top locales/platforms/app & agent versions.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `compressor`                  | Compressor funnel + sizes: unique users, opens, videos added, started/completed/failed, started-without-completion, batches, total/average sizes, saved bytes, success rate, average saving %, average duration.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `users`                       | Total/new/active users and the most recently active users.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `top-users`                   | Ranking of users, `--by compressions` (default) or `--by activity`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `user <email>`                | Full all-time detail for one user: ids, registration, last login/activity, sessions, tool usage, compression count, and a recent-events timeline.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `tools`                       | Per-tool opens, unique users, inputs, starts, completions, failures, and cancellations. Every local tool reports its own queue, so the columns mean the same thing in every row.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `events`                      | Breakdown by `event_name`: count and unique users.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `funnel`                      | Compressor conversion funnel by unique users: tool_opened → videos_added → compression_started → compression_completed, with conversion rates.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `onboarding`                  | First-run, install, pairing, and first-tool funnel.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `updates`                     | Update prompt, download, draining, restart, completion, and failure stages.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `sync <team-id\|owner-email>` | 028: every catalog sync job of one space, grouped by connection with its canonical feed job: kind, phase, state, age, last progress, attempts/lost leases, what a finished scan waits for, and the error code with its detail. Read from the whitelist view `analytics_catalog_sync_jobs`; never cursors, tokens or Drive names.                                                                                                                                                                                                                                                                                                                                                                        |
| `errors`                      | Error clusters by code, stage, fingerprint, tool, and local-app version.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `friction`                    | Sessions that opened without input, never started, never reached an outcome, or failed without recovery.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `features`                    | Feature impressions, interactions, successful operations, and unique users.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `themes`                      | Unique users grouped by their latest observed light/dark theme signal in the selected period. Users with no signal are unknown and excluded.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `navigation`                  | Route-change smoothness (058): sent attempts sliced by motion, destination, mode and final with p50/p95 time to content, skeleton/shift/stall counts; by build, browser and platform; and recent attempts that did not settle, showed a skeleton, shifted layout or stalled. Anomalies are always sent, 10% of ordinary attempts, ≤60 per session.                                                                                                                                                                                                                                                                                                                                                      |
| `journey <email>`             | Ordered per-user diagnostic timeline with builds, installation, session, flow, run, and sanitized properties. Bounded by `--period` (default `30d`; `--period all` for everything). `data.events` + `data.delivery_lag_ms`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `run <uuid>`                  | Complete ordered timeline for one operation.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `inspect <id>`                | 031: one attempt across every tool, oldest first — every event carrying the id as `run_id`, `flow_id`, or the `attempt_id`/`workflow_id` property. Adds `stages {expected, observed, missing}` from the coverage registry, `terminal {event, outcome}`, `last_proven_stage`, `delivery_lag_ms`, and the agent identity seen. Unknown id → `{ found: false }`.                                                                                                                                                                                                                                                                                                                                           |
| `diagnose <fingerprint>`      | All matching occurrences of one normalized error.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `cohorts`                     | Success/failure comparison by local-app version, platform, or web build (`--cohort-by`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `retention`                   | Registered users active again after 1, 7, and 30 days.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `team-workspace`              | Aggregate-only SC-001 onboarding and SC-005 find cohorts plus four independent, root-relative SC-009 team-week rates, and `data.storage` (011: connections, index completions, previews ready, attention by reason). Empty denominators are `insufficient`; weak weeks are never averaged away.                                                                                                                                                                                                                                                                                                                                                                                                         |
| `audit`                       | 031: the coverage registry (`scripts/analytics/coverage-registry.ts`) against the period — each capability `covered` / `partial` / `uncovered` / `declared_but_never_emitted` with its missing stages, orphan starts, unknown error codes per tool, delivery-report counters, web builds without link events, and `findings[]` with stable ids. `--write` saves `specs/031-platform-autoanalytics/analysis/<as_of date>.json`.                                                                                                                                                                                                                                                                          |
| `connection`                  | 032: the browser ↔ Agent link. Users with a lost link, losses and recoveries, time-to-recover p50/p95, recovery mode (auto / manual / local copy), failed checks by reason, "blocked by the browser" by browser family, page origin cohorts, `link_inconsistency` counts, and which web builds emit link events at all (`data.coverage`).                                                                                                                                                                                                                                                                                                                                                               |
| `investigate <id>`            | 033: one user's problem in one call. `<id>` is an email, `installation_id`, `run_id`, `flow_id` or `attempt_id`; default `--period 30d`. Returns `subject` (kind and opaque ids, never the email), `environment`, `sessions`, `operations` (failed / unfinished / cancelled runs rebuilt by `inspect`), `link`, `errors`, `journal_around_failures` (agent journal ±2 min around each failure), `sync` (summary of spaces the user owns), `coverage.blind_spots`, and ranked `findings[]` (`fact` / `hypothesis` / `insufficient`) with evidence and `code_locations`.                                                                                                                                  |
| `journal <id>`                | 033: the agent's diagnostic journal records the web forwarded (`agent_journal_records`) for an email, `installation_id` or `agent_instance_id`, oldest first (the newest `--limit`, default 200, when there are more): category, code, props, agent run, `recorded_at`, `received_at`, lag. Default `--period 30d` (the journal is kept 30 days).                                                                                                                                                                                                                                                                                                                                                       |
| `actions`                     | 090: which actions over files and folders were chosen (`team_material_action`): counts and users by action, by surface (row menu, right-click, inline icon, selection bar/menu, detail pane, keyboard, drag, empty-place menu, search result, task attachment, catalog row, the folder's toolbar), by storage (`r2`/`drive`) and by selection size (`1`, `2_5`, `6_20`, `21_plus`); `blocked` counts presses that only opened a lock's explanation. A choice is counted when made, not when it succeeded. The event carries four closed words and no name, path or id; they ride in `action_identifier`, `screen_identifier`, `input_method` and `source_kind`, keys the database guard already admits. |

### Options

| Option            | Meaning                                                                                                                                                                      |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--period <t>`    | `today`, `7d`, `30d`, `90d`, or `all`. Default `7d`.                                                                                                                         |
| `--days <n>`      | Rolling window of N days. Overrides `--period`.                                                                                                                              |
| `--by <field>`    | `top-users` only: `compressions` (default) or `activity`.                                                                                                                    |
| `--limit <n>`     | Row limit for list commands (default 10; `user` timeline default 20).                                                                                                        |
| `--cohort-by <v>` | `local-app-version` (default), `platform`, or `web-build`.                                                                                                                   |
| `--as-of <iso>`   | Any command: fix the window's end to this instant (`created_at <= as_of`). Echoed as `period.as_of`. A bare date means UTC midnight; anything else → `{ ok: false, error }`. |
| `--write`         | `audit` only: save the artifact to `specs/031-platform-autoanalytics/analysis/<date>.json`.                                                                                  |
| `--json`          | Emit only stable JSON. Without it, a human-readable table is printed.                                                                                                        |
| `-h`, `--help`    | Show usage.                                                                                                                                                                  |

Events older than 30 days are removed every night (daily totals stay; owner's decision 2026-12-21), so `90d` and `all` only ever return the last 30 days of events, and the CLI says so under the answer.

Period windows: `today` starts at UTC midnight; `7d/30d/90d` and `--days N` are
rolling windows ending "now" (or at `--as-of`); `all` has no lower bound. The
end bound is inclusive so a window pinned with `--as-of X` contains X itself;
for a window ending "now" the difference is a millisecond nobody can observe.

### Repeatable analysis (`--as-of`)

A diagnosis the agent will re-run must see the same rows twice. `--as-of
2026-10-10T00:00:00Z` fixes the end of the window to that instant for every
query the command runs, including `run`, `inspect` and `diagnose` (which have no
lower bound). Rows created after it are invisible even if they describe earlier
events, so a run whose terminal was delivered late is an orphan in that snapshot
and whole in the next.

### `delivery_lag_ms`

Every aggregating command (`overview`, `compressor`, `tools`, `events`, `funnel`,
`onboarding`, `updates`, `errors`, `friction`, `features`, `themes`, `navigation`, `cohorts`,
`retention`, `team-workspace`, `connection`, `journey`, `audit`) carries
`data.delivery_lag_ms: { p50, p95, samples }` — `percentile_cont` over
`created_at − occurred_at` in milliseconds across the period's events. A p95 of
minutes says the client buffered offline; `samples: 0` gives `null`s, never
zeros. `inspect` computes the same statistic over the one attempt's rows.

`journey.data.window_basis` is `created_at`: the requested period selects server receipt time, while the timeline is ordered by `occurred_at`. A delayed event can therefore describe an action from before the requested period. A pinned `--as-of` excludes events received after that instant, even when they occurred earlier.

Because `delivery_lag_ms` needs a home, the commands that used to return a bare
array now return an object: `tools → data.tools`, `events → data.events`,
`funnel → data.stages`, `onboarding`/`updates → data.stages`, `errors →
data.clusters`, `friction → data.signals`, `features → data.features` (+
`data.unsupported`), `cohorts → data.cohorts` (+ `cohort_by`, `note`), `journey
→ data.events`. Object-shaped commands only gained the field.

### `unsupported_by_producer`

The coverage registry knows which events a client actually emits today. A
signal whose evidence nobody emits is returned as
`{ "status": "unsupported_by_producer", "events": [...], "note": "..." }` in
place of a number, so a zero is never read as "it never happened":

- `updates`: every stage after `update_started` (`update_download_completed`,
  `update_verification_failed`, `update_deferred_busy`, `update_draining_started`,
  `update_restart_started`, `update_completed`, `update_failed`) — the Agent performs
  them and has no analytics client. Completion is proven by a later `agent_connected`
  with a newer `local_app_version`.
- `onboarding`: the legacy names `install_detected`, `local_app_check_*`,
  `local_app_launch_clicked`, `onboarding_started`, `onboarding_step_completed`,
  `onboarding_skipped`, and `pairing_*`.
- `friction`: `update_not_completed` (needs `update_completed`).
- `features`: `data.unsupported` lists `feature_disabled`. (`feature_help_opened` has a
  producer since 093: the referral rules window, `feature_identifier` = `referral-rules`.)
- `cohorts --cohort-by local-app-version`: rows without a local app version are the
  cohort `no_agent_context` (browser-only screens, before pairing), not `unknown`;
  `data.note` says so.

`audit` reports a capability as `declared_but_never_emitted` when a CLI metric
still computes from such an event; SC-014 wants that count at zero. The one
documented exception today is `team_preview_completed`, which `team-workspace`
counts as SC-009 discovery while no call site emits it.

### JSON shape

Success:

```json
{
  "ok": true,
  "command": "compressor",
  "generated_at": "2026-07-19T18:00:00.000Z",
  "period": { "token": "7d", "start": "2026-07-12T18:00:00.000Z", "end": "2026-07-19T18:00:00.000Z", "label": "last 7 days" },
  "data": { "unique_users": 12, "total_videos_compressed": 84, "success_rate": 0.95, ... }
}
```

Failure:

```json
{ "ok": false, "command": "user", "error": "No user found for \"x@y.com\"." }
```

The exact `data` fields per command are defined in
[`scripts/analytics/types.ts`](../scripts/analytics/types.ts) — that file is the
source of truth for the JSON contract.

## Where the data comes from

The CLI reads these objects in the production `public` schema:

- **`analytics_events`** — the first-party, allowlisted product event stream
  Event v2 adds idempotent event IDs, occurrence time and ordering, installation,
  flow/run IDs, web and local-app build identities, platform/architecture,
  per-tool contracts, and normalized errors. Raw files, paths, content, and logs
  remain excluded. Defined by the original analytics migration and
  `20260720130000_analytics_v2.sql`.
- **`analytics_users`** — a privacy-scoped view over `profiles` (+ `auth.users`
  for last-login only) created by
  `supabase/migrations/20260719130000_analytics_readonly.sql`. Exposes id, email,
  display name, language, plan, account status, registration, last activity, and
  last login — no auth secrets or raw metadata.
- **`analytics_team_workspace`** — an aggregate-input view for explicitly enrolled pilot
  teams. It exposes only a one-way opaque workspace key, member identity needed to join the
  event stream, membership dates, root-relative dates/state, and pilot interval. It excludes
  team names, emails, file/folder/Drive ids, metadata, content, provider payloads and secrets.

Event and property semantics (per-video vs per-batch, allowed property keys) come
straight from the analytics migration and `apps/web/src/analytics/`.

## Security

Read access is layered so writes are impossible:

1. **Dedicated role.** A least-privilege `wishly_analytics_ro` Postgres role with
   `LOGIN`, no superuser/createdb/createrole, and only `SELECT` on
   `analytics_events`, `analytics_users`, and the privacy-scoped
   `analytics_team_workspace` view. It has **no** INSERT/UPDATE/DELETE
   grant anywhere.
2. **Forced read-only.** The role has `default_transaction_read_only = on`, and
   the CLI additionally opens every connection with
   `-c default_transaction_read_only=on`.
3. **Fixed queries.** The agent chooses a _command_, not raw SQL. Every query is
   a hand-written, parameterized `SELECT` in `scripts/analytics/queries.ts`.
4. **SQL guard.** `assertReadOnlySql()` rejects anything that isn't a single
   `SELECT`/`WITH`, and refuses `INSERT/UPDATE/DELETE/DROP/ALTER/TRUNCATE/CREATE/…`
   or multi-statement input — a backstop against future edits.

No `service_role` key and no `postgres` superuser are used. The connection string
lives only in `.env` (gitignored); nothing secret is committed.

## One-time setup

Everything except the two secret-touching steps is already done in the migration.

### 1. Apply the migration

Authorize the Supabase CLI once, then push migrations:

```bash
npx supabase login          # interactive — run this yourself in the terminal
npx supabase link --project-ref <your-project-ref>
npm run analytics:migrate   # == npx supabase db push
```

This creates the `analytics_users` view, the `wishly_analytics_ro` role, its
grants, and the read-only RLS policy on `analytics_events`. The role is created
**without a password**, so it cannot log in until you set one.

### 2. Set the role's password

Pick a strong password and set it once. Easiest path — Supabase Dashboard →
**SQL Editor**:

```sql
alter role wishly_analytics_ro with password 'PUT-A-STRONG-PASSWORD-HERE';
```

(Or Dashboard → **Database → Roles → wishly_analytics_ro → set password**.)

### 3. Build the connection string

In Supabase Dashboard → **Connect** → **Session pooler**, copy the connection
string. It looks like:

```
postgresql://postgres.<project-ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres
```

Replace the user and password with the read-only role and the password you just
set (note the `.<project-ref>` suffix is required by the pooler):

```
postgresql://wishly_analytics_ro.<project-ref>:<your-password>@aws-0-<region>.pooler.supabase.com:5432/postgres
```

### 4. Add it to `.env`

```bash
ANALYTICS_DATABASE_URL=postgresql://wishly_analytics_ro.<project-ref>:<your-password>@aws-0-<region>.pooler.supabase.com:5432/postgres
```

`.env` is gitignored. That's it — `npm run analytics -- overview` now works.

> If your network can reach IPv6, the **Direct connection**
> (`db.<project-ref>.supabase.co:5432`) also works; there the username is just
> `wishly_analytics_ro` (no `.<project-ref>` suffix). The Session pooler is
> recommended because it is IPv4-friendly.

## Adding a new metric

1. Add a `SELECT` query (parameterized, read-only) to
   `scripts/analytics/queries.ts`, or extend an existing one. Reuse the
   `EVENTS_RANGE` predicate and `rangeParams(period)` for time windows.
2. Add its result type to `scripts/analytics/types.ts` (keep JSON field names
   stable — agents depend on them).
3. If it's a new command, wire it into the dispatch `switch` in
   `scripts/analytics/index.ts` and add a `format*` renderer in
   `scripts/analytics/format.ts`.
4. Add a case to the PGlite-backed test in `tests/analytics-queries.test.ts`
   (it runs the real SQL against an in-process Postgres — no Docker needed) and
   run `npx vitest run tests/analytics-queries.test.ts`.
5. If it exposes a new column/table, extend the grants in the
   `20260719130000_analytics_readonly` migration.

Keep everything `SELECT`-only; the `assertReadOnlySql` guard will reject writes.

### Team workspace metric semantics

`team-workspace` uses only parameterized `SELECT` queries. SC-001 is a fixed 20-attempt
cohort and passes at 18 successful, fully completed onboarding flows within five minutes.
SC-005 is a fixed 20-attempt cohort, five attempts per GEO/offer/language/category cue, and
passes at 18 unaided exact finds within 30 seconds.

SC-009 returns weeks 1–4 separately from each enrolled team's root connection. A team-week
enters the denominator only when the pilot interval covers the window start, the latest root
is not detached, at least two members were active at the window start, and the event stream
contains an authenticated workspace session during that week. The numerator additionally
requires both discovery (successful find or useful preview) and production (successful file
operation or returned workflow). A zero denominator is `insufficient`. `all_windows_pass`
is false if any week fails, null if none fail but any is insufficient, and true only when all
four pass. The command's final privacy guard refuses identifying fields or values before JSON
is printed.

### Coverage audit and attempt inspection (feature 031)

`audit` compares `scripts/analytics/coverage-registry.ts` — every capability with its
start/terminal events, correlation id, readiness and error events, platforms,
unobservable stages and producer status — with the period's events:

- `covered`: a start and a terminal observed, carrying the same `run_id` / `flow_id` /
  `attempt_id` / `workflow_id` at least once.
- `partial`: `missing` lists what did not arrive (`terminal`, `start`, `readiness`,
  `start_correlation`, `terminal_correlation`, `correlated_pair`).
- `uncovered`: no event of the capability in the period. `producer_status` tells a
  blind spot (`unsupported_by_producer`) from an unused or broken producer (`emitted`).
- `declared_but_never_emitted`: a metric input with no producer anywhere.
- `orphan_starts`: start ids that met no terminal in the period; `samples` is the
  number of start events.
- `unknown_codes`: per tool, failure rows whose `error_code` / `error_stage` resolved to
  `unknown` (SC-015 wants `error_stage ≠ unknown` for ≥ 95%).
- `delivery`: sums of `analytics_delivery_report` counters (`rejected`, `evicted`,
  `expired`) and `by_event` splits; `reports: 0` means losses are unknown.
- `uncovered_builds`: web builds that emitted no link event (same shape as
  `connection.coverage`).
- `findings[]`: ordered by severity; `id` is `sha256("<capability>|<status>|<sorted
missing>")`, so a repeated audit of the same snapshot yields the same ids and
  `--write` produces byte-identical files (SC-017). `team.sync` is read from the
  authoritative view `analytics_catalog_sync_jobs`, not the event stream.

`inspect <id>` matches `run_id` and `flow_id` as columns and `attempt_id` /
`workflow_id` as properties (the `attempt_id` column arrives with the envelope v3
migration; until then only the property is read, and `agent.agent_instance_id` is
`null` with a note). The capability is inferred from the registry by the start/terminal
events (and `tool`) the rows carry; `stages.expected` lists the stages that have event
evidence, `observed` the ones proven by a row, `last_proven_stage` the furthest of them,
and `terminal` the latest terminal row with its outcome. Properties pass through the
client's own allowlist (`ANALYTICS_PROPERTY_KEYS`), as do `journey`, `run` and
`diagnose`.

### Connection metric semantics (feature 032)

`connection` reads the seven link events a 032 web build emits —
`link_check_started`, `link_check_completed`, `link_lost`, `link_recovered`,
`reconnect_clicked`, `blocked_by_browser_detected`, `link_inconsistency` — plus the
`pairing_*` properties they share. Everything is an aggregate; no user, session,
installation or instance id is returned.

- `users_with_loss` / `losses` / `recoveries` count `link_lost` and `link_recovered`.
- `recovery_ms.p50` / `p95` are `percentile_cont` over `duration_ms` of `link_recovered`
  (how long the break lasted; the client clamps it to one day); `samples` says how
  many recoveries carried a duration. Both are `null` with no samples.
- `recovery_mode` splits recoveries into `auto`, `manual` (the person clicked
  "Reconnect") and `local_copy` (the page was reopened from the Agent's own origin).
- `failed_checks_by_reason` groups `link_check_completed` with outcome `failure` or
  `blocked` by `link_reason` (FR-012 vocabulary); `unknown` is a real bucket.
  **Web builds from the 2026-11-20 backend audit on send fewer of these.** A background
  retry (`link_trigger: retry`) that ends exactly like the failure already reported — same
  outcome, reason and stage — is not sent; the same failure is said again once an hour, and
  every `pairing_rejected` is always sent. Earlier builds (1.4.4 … 1.5.8, and the copy an
  older Agent serves on loopback) send every fifteen-second retry, so the change arrives per
  web build, not on a date. What this does to each reader:
  - `failed_checks_by_reason.events` counts failures that carried news — the first of a
    streak, a change of reason, a check someone asked for, the hourly repeat — not polling
    ticks. Never compare `events` across the two kinds of build. `users` is comparable for any
    period of an hour or longer, because a failing tab still reports at least hourly.
  - `origins` and `coverage.web_builds_without` see a failing tab at least once an hour, so a
    build is not mistaken for one that emits no link events.
  - `retention` and the admin daily activity count a person as active on any event. A tab
    left open on a failing link still produces one pair an hour, so it keeps counting as
    before; a tab left open on a _working_ link never produced link events at all.
  - `analytics_daily_events` keeps per-day totals for ever: the `link_check_*` rows drop by
    two orders of magnitude from the day a person's browser loads a new build.
  - `investigate` counts `pairing_rejected` rows to find a token that is refused again and
    again; those are exempt from the suppression for that reason.
- `blocked_by_browser` counts distinct users per `browser_family` on
  `blocked_by_browser_detected`; `origins` is the `hosted` / `local_copy` cohort over
  every link event that carries `link_origin`.
- `inconsistencies` counts `link_inconsistency` — the stream said open while a request
  said 401/403/connection failed. It is the headline indicator of the 032 bug class.
- `coverage.web_builds_without` lists the web builds seen in the period that emitted no
  link event at all. They predate 032 or lost analytics; the list is there so a zero
  elsewhere is read as "not observed", never as "no breaks". Pair this command with
  `journey <email>` to see one person's attempts in order.

### Investigation and agent journal semantics (feature 033)

- **Subject.** An email resolves through `analytics_users` and is never
  printed. A uuid is tried as a `run_id`, `flow_id`, `installation_id` (events,
  then journal) and user id, in that order; any other opaque id as an
  `attempt_id` / `workflow_id`. A run, flow or attempt investigates its user
  and lists that operation first. Nothing matching → `{ ok: false }`.
- **Bounds.** Events are read by `created_at` within the period (newest 5000),
  journal records by `received_at <= end` and `recorded_at >= start − 2 min`.
  `--as-of` pins both, so a repeated investigation returns the same `data`.
- **Operations.** Rows are grouped by `run_id`, else `workflow_id`, else
  `attempt_id`; groups that did not end in success (at most 25) are rebuilt
  with `inspect` (stages, chain, terminal). `error_code` / `fingerprint` come
  from the group's `error_occurred`; a failure without one reads `unknown`.
- **Journal around failures.** Records within ±2 min of a failed or unfinished
  operation, an `error_occurred` outside an operation, a failed `tool_ready`
  or a `link_lost`, matched by the failure's agent instance (or installation).
  Props are re-checked against the server fence of `ingest_agent_journal`.
- **Findings** (sorted by severity, then fact → hypothesis → insufficient,
  newest first; `id` = sha256 of rule and key):
  - `failed_operation_code` — fact: a failed run with a code; stage, code and
    code locations of `<tool>:<stage>:<code>`.
  - `failed_operation_unknown_with_journal` — hypothesis: a failed run without
    a code with notable journal records near it (spawn/picker failures,
    restarts, stream evictions, auth refusals, drain); cites `journal:<category>:<code>`.
  - `failed_operation_unknown` — insufficient: no code and no journal.
  - `journal_tool_failure` — fact: `spawn:exited` `nonzero`/`spawn_error`, or
    `picker:exit` `failed`/`unavailable`/`timeout`, or `picker:visibility_unknown`
    within ±2 min of a failure.
  - `unfinished_operation` — hypothesis: a run with no terminal.
  - `error_event` — fact (insufficient for `unknown`): `error_occurred` outside a run.
  - `tool_ready_failure` — fact: `readiness:<stage>:<code>`.
  - `link_lost_unrecovered` — fact: `link_lost` with no later `link_recovered`
    of the same flow in the period; `link_manual_recovery` — fact (low);
    `pairing_rejected_repeated` — fact when ≥ 2 rejections.
  - `stale_agent` — hypothesis: the user's latest local app version is older
    than the newest any user ran in the period.
  - `no_events` — insufficient: nothing from this subject in the period, with
    the blind spots as evidence; `journal_missing` — insufficient (low):
    failures but no journal record.
- **Blind spots.** `no_events_in_period`, `analytics_disabled` (account
  active, no events), `web_build_without_link_events`,
  `agent_version_without_journal`, `agent_journal_missing`,
  `analytics_delivery_losses`, `sync_unavailable`, `journal_table_missing`,
  `envelope_v3_missing` (see schema detection below).
- **Code map.** `scripts/analytics/code-map.ts` maps every
  `<tool>:<stage>:<code>` of the closed lists, every `journal:<category>:<code>`
  the agent writes, every `link:<reason>`, `readiness:<stage>:*`, `team:<stage>:*`
  and `agent:stale_version` to files and a check sentence; lookups fall back
  to `<tool>:<stage>:*`, then `<tool>:*`.
- **Privacy.** `investigateOutputIsPrivate` refuses any address, URL,
  credential or path in the output, except repo-relative source files in
  `code_locations[].files`; both commands fail closed when it does.

Privacy rejection reports only a closed `Privacy category` in the error hint (forbidden key, source file, address, URL, path or credential). It never prints the rejected value, field name or key path. Producer prose must pass the same strict guard as observed evidence.

### Schema detection (databases before the 031/033 migrations)

The CLI can run ahead of the migrations it reads. Once per process,
`scripts/analytics/schema.ts` runs one read-only `information_schema` query
(bound parameters) for the envelope v3 columns of `analytics_events`
(`attempt_id`, `agent_instance_id`, `agent_platform`; migration
`20261117110000`) and the tables `agent_journal_records` (20261124100000),
`analytics_daily_events` / `analytics_daily_tool_outcomes` (20261120100000)
and `analytics_catalog_sync_jobs`. `information_schema` only lists what the
role can read, so an object without a grant counts as missing. Each query then
picks one of two fixed SQL fragments — `attempt_id` from
`coalesce(e.attempt_id, properties)` or from `properties` alone; the Agent
instance and platform as the column or `null` — and skips journal or sync
reads entirely when the table is absent. Nothing typed by a user is ever
interpolated. What the commands say about it:

- `investigate` and `audit` carry `data.schema` (`events`, `tables`,
  `missing`). `investigate` adds the blind spots `envelope_v3_missing` (values:
  the missing columns), `journal_table_missing` (and then does not claim
  `agent_journal_missing` / `agent_version_without_journal`, which would mean
  "readable but empty") and `sync_unavailable`.
- `journal` returns `ok: true` with
  `data: { available: false, reason: 'journal_table_missing', records: [] }` —
  unknown, not "no records".
- `inspect` adds `data.schema` (`missing`, `note`) when an envelope v3 column is
  missing; Agent run ids and platforms are then empty because they are unknown.
- `audit` adds `data.schema.note`, and reports the sync capability as
  `uncovered` with `missing: ['analytics_catalog_sync_jobs']` when the view is
  not visible.

Tests build both schemas: `createAnalyticsDb({ schema: 'pre-031' })` in
`tests/support/analytics-pglite.ts`, exercised by
`tests/analytics-schema-compat.test.ts`.

## Legacy media inventory (feature 030)

`scripts/restitch-bucket-inventory.mjs` lists what the two legacy Storage buckets still hold
(`team-restitch-images`, `team-thumbnail-cache`), grouped by space and by publishing member,
as one JSON document on stdout. It uses the Storage API with the service key and only ever
lists; nothing is removed or written. Its output is the input to the approved object list in
`supabase/migrations/20261105100000_restitch_bucket_retirement.sql`.

```sh
SUPABASE_URL=https://<ref>.supabase.co SUPABASE_SERVICE_ROLE_KEY=... \
  node scripts/restitch-bucket-inventory.mjs > inventory.json
```

Pass `--bucket team-restitch-images` to list one bucket. The service key is read from the
environment for the one call and is never written anywhere.

### Launch result reuse

`inspect <launch_id|generation_id> --json` includes
`data.launches.generations[].reuse_evidence` when the diagnostic view supports it.
`video_operation_id` identifies the processed-video receipt; `video_generation_id`
identifies the generation that actually processed it. A different generation ID
means the registered result reused an earlier video. `catalog_revision_id`
identifies a prior revision whose exact catalog reference was reused. Null IDs
do not prove fresh processing: the operation may be pending or its provenance
unavailable. A null `reuse_evidence` object is an explicit coverage gap. These
opaque IDs contain no configuration, media content, URLs, or file names.

# Product catalog update diagnosis (039)

`npm run analytics -- catalog team <team-id> --limit 10 --json` discovers recent
catalog attempts within one space when the catalog UUID is unavailable. It returns
at most 50 catalogs with three attempts each, including current video queue state,
operation stage, lease expiry and explicit blind spots. No catalog names or URLs
are queried. The evidence is current, as with the per-catalog command.

`npm run analytics -- catalog <catalog-id|attempt-id> --json` reads the bounded,
content-free `analytics_catalog_updates` projection. It reports the current
schedule, last verified success, later failure, and recent attempts with source,
profile version, result, safe error code and Drive readback evidence. `unknown`
and missing per-stage timing remain explicit blind spots. The command uses the
same SELECT-only connection as the other analytics commands.

`claim_eligibility` is a current snapshot from the restricted
`analytics_catalog_claim_eligibility` view. Its blockers use the same predicates as
job claiming: earlier open operations, missing output receipts, recovery holds,
retry deadlines, live source linkage and updater selection. Up to 20 blocking
prior operations include their identifiers, stage, handoff deadline and execution,
upload and provider-result flags, with explicit truncation. Native claimant
entries additionally expose permission, delegation and busy-member blockers
(maximum 20; truncation is explicit). No credentials, filenames or URLs are read.
Missing deployments report `unavailable`, never an empty healthy queue.

`investigate` includes up to 50 currently queued catalogs in owned teams and
labels that scope explicitly. With `--as-of`, this live projection is omitted:
historical eligibility cannot be reconstructed. Member-only teams require the
explicit `catalog team` command. `recovery_empty_claim` journal records identify
a successful broker poll returning no job, sampled at most once per five minutes
per delegation per agent lifetime. They prove neither execution nor the server's
historical exclusion reason. Forwarding still requires a browser connection;
missing or delayed journal delivery remains unknown.

## Catalog schedule trends and visual reports

```bash
npm run analytics -- catalog-trends --period 7d --html /tmp/catalog-trends.html --json
npm run analytics -- catalog-trends user@example.com --period 30d --html /tmp/catalog-user.html --json
npm run analytics -- catalog-trends --days 14 --as-of 2026-10-20T00:00:00Z --limit 50 --json
```

The optional `--html` creates a self-contained local report with SVG charts: current schedule distribution, distinct selecting actors, confirmed selections, daily changes, daily end-state distribution, interval transitions, custom hours, option adoption, saved clock/day settings and per-user catalog change tracks. It makes no network requests. The report path is returned in `data.report_path`; without `--html` no report file is written. `--limit` controls detailed users (default 20, maximum 500); timeline details and daily series declare their own bounds. Population aggregates are not capped. A user dropdown selects among included user histories; request a scoped CLI report for a specific user outside that sample.

The source is the restricted, transaction-backed settings journal, not clicks. Individual, bulk, legacy interval and undo writers share that capture boundary. No-op, rolled-back, failed and ordinary next-run updates are not preferences. A baseline is a dated observation and is excluded from selection/transition counts. Collection cannot recover choices made before installation. Missing access or disabled capture is reported explicitly; it must not be read as zero usage. UTC defines report day boundaries; saved wall clocks retain their own IANA zone.

Current stock counts active/nondeleted catalogs at `as_of`. Current actor scope means the latest known settings editor, not workspace ownership; baselines or system changes may have no known actor. Selection counts count committed cadence changes; distinct actors are deduplicated per interval and can occur in multiple intervals. Aliases such as 24h/daily share comparison buckets and retain raw keys. A user's first/latest observed settings states span the requested evidence and multiple catalogs, not an asserted universal preference. Per-catalog point timelines show edits that user actually performed; they do not assert that no other editor changed the catalog between points. Historical records may remain after archival so old trends still have closure.

Apply `20261204170000_catalog_settings_journal.sql` through the normal release process before production reporting. It captures current settings as migration observations and grants only the existing read-only analytics role access to the bounded whitelist views. The browser's correlated `catalog_manager_*` flows remain the separate source for attempted/failed/cancelled changes and visible delivery; a journal row proves commit, not browser visibility. CLI output contains opaque user/catalog IDs and bounded setting values, not catalog names, content, paths, URLs or secrets.

### Відновлення тарифної паузи (034)

`investigate`, `inspect`, `sync` та `audit` додатково читають `analytics_workspace_recovery`, якщо
projection доступна. Registered/queued не означає started або completed. Відсутня projection,
невідомий код, обрізаний список і непідтверджена доставка явно вказуються як blind spots.
`--as-of` не реконструює попередній стан зміненого recovery item: новіший mutable запис пропускається.
Результат обмежений 100 items; жодні credentials чи користувацький контент не читаються.

### Відкликання фонового виконавця (036)

`investigate <email> --json` розпізнає native journal `team:recovery_retirement` і повертає
finding `recovery_retirement`. Кореляція — opaque delegation ID та native instance; усередині
однієї instance останній запис визначається `seq`, а не порядком доставки. Різні boot не
впорядковуються лише за локальним годинником. Це спостережений стан, а не live-запит до агента.

- `pending_server`: локальне відкликання збережено; server acknowledgement невідоме.
- `server_confirmed`: підтвердження сервера збережено; цей етап ще не доводить очищення ключа.
- `pending_local_cleanup`: серверне відкликання підтверджено, локальне очищення ще не завершене.
- `local_complete`: спостережено підтвердження сервера та завершення локального очищення.
- `server_unknown`: потрібного захищеного handle немає; результат на сервері невідомий.

Невідомі етапи/прив'язки залишаються insufficient і не відображають довільний текст із props.
Відсутній або недоставлений журнал не означає успішного виходу. Залишковий refresh handle не
видаляти до підтвердження; processing не повторювати для діагностики відкликання.

`audit` має окрему capability `team.recovery_retirement`: читає тільки відповідні journal groups,
поважає recorded/received `--as-of` і не використовує sync jobs як доказ. Невідомий server ack,
незавершене очищення та невідомий stage/binding явно в missing. Browser-only logout без доступного
native і придатної сесії ще не має підтвердженого diagnostic receipt; capability залишається partial
(або uncovered без даних). Не вважати це production acceptance усієї 036.

### Зміна доступу у відкритому просторі (036)

`investigate <email> --json` додатково повертає `data.membership_access`: не більше 100
поточних own-row revisions і час їхньої зміни зі restricted projection. Revision доводить
продукцію invalidation, а не отримання браузером; `browser_delivery` лишається `unknown`.
Перезаписані revisions не відновлюються історично, зміни після `--as-of` пропускаються явно.
Якщо view/SELECT privilege немає, `supported=false` і named blind spot, а не нуль змін.

`audit`/`inspect` знають capability `members.access_refresh`: correlated `operation_started`
→ `operation_completed|failed` з `flow_step=member_access_refresh`. Completion доводить
authoritative access reread; видимий DOM потребує окремого browser evidence. Відсутній terminal,
пропущений signal або перерваний браузер не означають успіх. Code map веде до Realtime owner,
TeamContext та additive membership signal migration. Permission values і target email не збираються.

Own-row revision також змінюється у поточних менеджерів при membership/invitation changes (036,06132000). Це не означає, що власні права цієї особи змінилися: signal лише вимагає reread. MembersSection використовує спільну revision для списку людей, invitations і seats; list attempts мають окремі correlated terminals. RLS усе ще відкриває лише власний signal row.

### Profile synchronization across tabs

`inspect <attempt-id>`, `investigate <email>` and `audit` distinguish
`account.profile_update` from `account.profile_refresh`. A completed source write
does not acknowledge delivery to another tab. Refresh failures retain the last
known profile and retry on activation; a missing terminal after identity change
remains unknown. Closed causes are `PROFILE_UPDATE_FAILED`,
`PROFILE_REFRESH_FAILED` and `PROFILE_REFRESH_TIMEOUT`. Diagnostics contain no
profile values or browser credentials. Automatic beta collection stays disabled;
explicit synthetic acceptance capture verifies the collector and read-only CLI.

### Web-only release diagnosis

A web-only mini release keeps `local_app_version` unchanged and sets `web_build_id` to `web:<source SHA>:<configuration digest prefix>`. Compare web cohorts separately from agent cohorts. Operator stages have no central event producer: `update.web_release` explicitly reports this blind spot. Read `npm run release:web -- --report` for the correlated local run, stage durations and bounded failure; candidate runtime receipt and exact live-byte readback provide fallback evidence. An unresolved publication blocks further release writes until `npm run release:web -- --reconcile` confirms its archived bytes on the live binding. Reconciliation never uploads or rebuilds.

### Публічні картинки каталогу — R2 (045)

```bash
npm run analytics -- catalog-images <team-id|import-id|entry-id|publication-id|catalog-attempt-id> --period 30d --json
npm run analytics -- catalog-images <id> --as-of <iso> --limit 100 --cursor <next_cursor> --json
npm run analytics -- investigate <user-email> --as-of <iso> --json
npm run analytics -- inspect <import-id|entry-id> --as-of <iso> --json
```

`catalog-images` читає immutable journal через обмежені SELECT-only projections;
інтернет-запитів до R2 і змін production немає. `next_cursor` продовжує сторінку
того самого періоду й `--as-of`. `last_proven_stage`, terminal, findings,
code_locations та capture health відокремлюють публікацію, готовність словника й
використання в каталозі. Звичайні картинки без класифікації — дозволений
випадковий режим, не помилка.

`pool_added` і `pool_removed` зберігають історію доступності для майбутнього
вибору. Finding `POOL_REMOVED` пояснює вилучення з пулу, навіть якщо сама
publication досі ready для старих каталогів. Це не підтвердження видалення
об'єкта: для revoke читайте окремі publication/purge receipts. Browser lifecycle
remove/revoke містить flow і publication UUID, requested/accepted/failure та
result_visible після React commit; останній підтверджує видиму зміну списку,
а не завершене очищення сховища чи зовнішніх кешів.

`journey`, `investigate`, `inspect`, `catalog` та `audit` доповнені цими доказами.
Недоступна projection, вимкнений trigger, пропущений stage, пізній запис,
обрізана сторінка та невідомий код не стають зеленим статусом. Audit вимагає
корельований повний ланцюжок і справні capture triggers, не лише наявність події.
Результати копіювання промпту містять лише fixed version/action/cause — без
тексту промпту або clipboard.

Деталізовані очищені записи утримуються 30 днів, глобальні агрегати без user/team
ідентичностей — 90. Bounded retention cron видаляє до 1000 detail records за
прохід; при відставанні очищення реальний backlog перевіряється окремо.
Publication/use/purge receipts мають власне операційне утримання й не видаляються
цим cron. Встановлення projection не відновлює пропущену історію.

Готовий публічний GET не доводить зовнішню генерацію, візуальну правдивість назви,
видимість результату в браузері або прийняття Meta. Provider billing, cache hit
ratio й object requests лишаються `unsupported_by_producer`, доки немає окремих
перевірених метрик. Поточний retained-ready storage показується тільки для
просторів із bounded evidence та не реконструюється як історичний `--as-of`.
Для сценарного бюджету використовуйте калькулятор у
`specs/045-catalog-r2-images/cost-model.py`; це оцінка, не фактичний рахунок.

### Deleted spaces

`npm run analytics -- space-removals [team-id]` reads `public.analytics_space_removals`: until when
each deleted space can come back, whether its rows are being erased, how many went, and which table
refused with which code. `due` or `erasing` a day after `purge_after`, or a `last_error`, means the
erasing is stuck. The files follow it in `npm run analytics -- space-storage [team-id]`.

### Files that tasks let go of

`npm run analytics -- task-cleanup` reads `public.analytics_task_cleanup_search`: how many files wait
to be searched for, how many may go, and where the last pass stands. `uncovered_tables` names tables
without the fence `task_cleanup_reference_fence`: until they get it, or their reason in
`private.task_cleanup_exempt_tables()`, no file goes.

### Support bot

`npm run analytics -- support-bot` reads `public.analytics_support_*`: whether the Telegram bot is on,
what the model cost this month, the figures of the last 14 days, and up to 100 conversations without
a name or a word of them. `findings` lists a countdown the bot missed, a message that waits to be sent
for over ten minutes, a person who waits for support for over a day, and a spent month. `undelivered`
counts messages Telegram refused or never confirmed; those are not sent again.

### The pool of a team

`npm run analytics -- space-storage <team-id>` also gives `team_pool` (`public.analytics_team_pools`):
what is paid for, what is free, and for each buyer the share, what their people hold, the room left
and what their started catalogs will still take (`promised_bytes`), with the open requests and the
last changes. Ids and numbers only. «Не вистачає місця» with free space in the team is a full share:
look at that buyer's `room_bytes` less `promised_bytes`. `pool: false` means no share holds anyone
there (another plan, or paying is closed).

### A team of spaces on one plan, and the trial without money

The same command gives `crew` (`public.analytics_crew_spaces`) for a space of a team: `home_id` is the
head's space, `plan_held` and `plan_until` say whether the head's «Team» plan carries the spaces now,
`share` and `held_from` what this space has of it and since when, `uses` what it takes, `own` its own
plan, which waits underneath (`days_stand`: its days do not run meanwhile). For the head's space there
are also `pool`, `free`, `needs` and `spaces`. `trial: true` means the head pays with a press.

`npm run analytics -- billing` counts such invoices in `data.trial` only: `summary` is money.

### Weekly catalog text replacement

`npm run analytics -- catalog-texts <team-id|run-id> --period 30d --json`
reports the saved schedule and its content-free run journal, including failure code,
lease recovery and atomic commit. `--as-of` reports historical journal evidence only;
current settings are deliberately omitted. `--limit` is bounded at 500 and truncation
is explicit. A committed replacement changes the saved text list; it does not prove
that existing catalogs or an open browser received new content. Missing source
projections, inactive capture and pre-installation history remain explicit.

### Windows startup diagnosis

`investigate` reports `native_launcher_unobserved` even when the agent journal contains successful boot and listening records: those records do not prove that the native launcher accepted readiness, nor explain a readiness error followed by child termination. `audit` keeps `onboarding.windows_launcher` uncovered until the native producer and delivery chain are verified (platform analytics tasks T027–T030). Do not infer that a proxy caused a user's incident from the reproduced proxy failure alone.

A reconnect has a new attempt ID. The reader accepts a later `link_recovered` in the same non-null browser session and installation even when its flow differs from `link_lost`; another session or installation does not resolve that loss. Browser recovery still does not prove that a native startup dialog disappeared or that the user's media operation completed.

`investigate.catalog_generations` reads the restricted durable catalog snapshot
when its migration is installed. It exposes opaque intent/operation correlation,
closed states/codes and checkpoint-presence flags only. Missing projection or
grant is explicit; current checkpoints do not reconstruct historical as-of
stages or prove browser delivery. No request, checkpoint or provider payload is
returned.

`database-performance`, `database-health`, `database-tables` and
`database-retention` report current observations, not recorded historical
snapshots. They reject `--as-of` before making any request. Performance statement
counters are cumulative and cron/log aggregates cover the most recent hour;
these sources cannot reconstruct an earlier incident from a pinned date.

Browser token recovery retries a rejected request only while the same settled authentication intent still owns it. Interactive sign-in writes `pending:<opaque UUID>` before SDK work and a fresh opaque UUID after completion under the same cross-tab lock. A request captured during the pending phase, a changed intent, unavailable intent storage, or a canceled caller receives its original API failure without replay. A failed completion write leaves the pending marker and fails closed; ordinary token rotation does not change this intent. This marker contains no account identity or credential. The regression suite covers requests begun before and during a pending login, cancellation during refresh, and completion-storage failure. This protects automatic replay; it does not establish browser delivery of an earlier result.

Authentication recovery binds a PostgREST replay to the refreshed owner's token on the original lazy request builder before SDK token acquisition can await another login. A native HTTP caller must supply an explicit token-bound retry (finance XLSX export does); opaque Promises are never automatically invoked again. A retry result observed after ownership changes is withheld in favor of the original failure. The real SDK regression checks HTTP credentials across a delayed token read, cancellation during refresh, and binary export recovery. Note saves within one mounted actor/client/material scope run in invocation order; later local saves wait for an earlier server outcome, and rereads wait for the pending save. This does not serialize writes from other browsers or reconstruct uncertain server outcomes.

Catalog generation snapshots in `investigate --json` include `performance` for accepted
attempts recorded after the catalog performance migration. It contains `attempt` and
`steps.<closed-stage>.{calls,total_ms}`. Timings include failed boundaries, overlap when
one boundary contains another, and exclude the final checkpoint acknowledgement.
Missing or mismatched-attempt receipts return null, never zero. Pre-acceptance work,
transition history and browser delivery remain unobserved. No URL/content is projected.

### Bulk trash failure sources

For `journey <email> --json` and `inspect <flow-id> --json`, workspace bulk-trash
stage events with `action_identifier=diagnostic` carry a closed `source_kind`:
`trash_refresh` (initial receipt read), `trash_prepare` (hosted retry preparation),
`trash_mark_request` (request marker), `trash_request` (file-operation call),
`trash_reconcile` (receipt readback), `trash_overlap` (selection already in flight),
and `trash_start` (group acceptance). `error_code` is sanitized and
`error_fingerprint=workspace:receipt` supplies the code locations. These signals
retain group flow/attempt correlation, not file names or provider payloads.

A diagnostic has unknown outcome and does not close the group. A repeated click
rejected with WRONG_STATE can coexist with an earlier accepted partial deletion;
inspect both flows. NOT_FOUND or PERMISSION_DENIED on a call does not prove no
provider mutation occurred. Inspect authoritative receipts before retrying.
Historical signals without source_kind cannot reconstruct the failure source;
trash_request does not distinguish internal Drive substeps or swallowed companion
cleanup errors. Beta analytics remains disabled.

### Native architecture cohorts (049)

`npm run analytics -- cohorts --cohort-by agent-architecture --json` groups by native platform, runtime CPU and local build. `macos:x64` is distinct from `windows:x64`; a runtime under translation does not prove physical Intel hardware. `investigate` and `inspect` expose native fields separately from existing browser `architectures`. Missing legacy identity stays unknown with an explicit investigation blind spot. No download click proves bytes/install/boot, and no terminal without visible-result evidence proves delivery. The forward SQL guard migration must ship through the normal release before new properties reach production; no report command applies it.

Installer request intent is `properties.installer_target` and is projected separately as `requested_installer_targets` by inspect/investigate. `properties.package_target` describes observed installed metadata from the native health context. A fresh download request never establishes native architecture, installation or successful delivery.

### Відео каталогу в R2 (050)

```bash
npm run analytics -- catalog-video-r2 <team-id|catalog-id|source-material-id|copy-id> --period 30d --json
npm run analytics -- catalog-video-r2 <id> --as-of <iso> --limit 100 --cursor <next_cursor> --json
npm run analytics -- investigate <user-email> --as-of <iso> --json
```

`catalog-video-r2` читає immutable journal `analytics_catalog_video_r2_journal`
через SELECT-only projections; запитів до R2 і змін production немає. Стадії —
`configured → planned → uploading → part_verified → verifying → ready →
confirmed`, далі `retiring → deleted` і `purged`; `failed` з закритим кодом
причини (`VIDEO_R2_*`, `SOURCE_CHANGED`, `TOO_LARGE`, `PERMISSION_DENIED`).
`proof.full_hash_verified` каже, чи звірено повну контрольну суму джерела, чи
копію доведено лише частинами й пробами (межа доказу, не помилка); `link_kind`
у стадії `confirmed` — на яке посилання каталог підтверджено. `observed_copies`
— поточні стани копій простору (не історичні байти). Публічний GET доводить
доступність у точці перевірки, а не прийняття зовнішньою платформою; вартість —
лише оцінка з публічного прайсу. `investigate` додає ці знахідки під правилом
`catalog_video_r2_copy` з fingerprint `catalog:video_r2:<code>`.

## Global white-image status052

`global-images [--image UUID] [--at-least N] [--sort id|uses] [--limit1..100]
[--cursor CURSOR] [--cleanup] --json` reads only narrowly granted global
projections. Default50 rows. All use/slot totals are exact decimal strings.
5000 is informational;200 controls URL-issued bindings, never ad impressions.

Summary and page share one SQL snapshot. The cursor binds a SHA256 fingerprint
of status-visible tuples, environment, policy epoch, filter and sort, with60-second
TTL. `cursor_stale` requires a new first-page observation; never silently combine
snapshots. `--as-of` reports historical_unknown for mutable counters. Cleanup is a
current observation with explicit unknown/overdue/external_untouched work. Missing
projections or capture remain unknown. `catalog-images`, `inspect`, `investigate`
and `audit` retain their historical contracts and include global server evidence.

## Vady — the detector of silent failures (phase 1)

`npm run analytics -- vady [--approved] [--status <s>] [--id <uuid>] [--json]` reads what the
detector in the database has found, through the SELECT-only projections of
`20261231920000_vady_foundation.sql`: `public.analytics_vady_findings` (a finding is a class and a
cause; its counts, status, written report and `notify_reason`), `analytics_vady_finding_subjects`
(who exactly: `catalog:<id>` and the like, with the space id and what the check saw),
`analytics_vady_events` (the journal: opened, cleared, regression, status, heal, notified,
quiet_closed (stayed `new` and gone for a day), digest_sent (a daily or weekly summary went out) —
no kind that can carry a chat or a token), `analytics_vady_runs` (each pass, the checks that failed
and how long each took) and `analytics_vady_classes` (the registry). `private.vady_settings` is
not readable by the analytics role.

Retention (`20261231996800_vady_retention.sql`): the detector's data is kept 14 days. A daily job
removes pass records older than 14 days, findings cleared for more than 14 days (not `approved`,
`in_progress` or a `later` still running; their subjects with them), journal lines of removed
findings older than 14 days (cost and budget lines for the current and the previous month stay) and
old digests. An open finding is never removed. A finding that returns after its row was removed is
a new finding — `new`, no `reopened_count`, no memory of `fixed` or `ignored`. Each run writes one
journal line of kind `retention` with the counts.

- No flag: findings that are open now, and those in `approved` or `in_progress` even after they
  cleared (an agent still owes their `fixed`); never `ignored`. Up to 30 open subjects each;
  `subjects_truncated` says there are more.
- `--approved`: only what the owner told agents to fix. `--status <s>`: one status, cleared
  findings included. `--id <uuid>`: one finding with up to 500 subjects (cleared too) and its last
  50 journal rows, newest first.
- `data.detector` is the last pass: `last_run_at`, `minutes_since_last_run`, `checks_failed`,
  `silent` (no pass for more than 30 minutes; the detector passes every 10). A silent detector makes the list stale, not clean;
  the command says so first in `blind_spots`. Before the projections exist the answer is
  `status: "unsupported"` — never an empty list that reads as «nothing wrong».
- `report` is written by the edge function `vady` (`/tick`, phase 2; model, line and text in
  `owner_line`, `report_md`, `report_model`); `report.stale` is true when the evidence
  changed after the report was written.
- `--as-of` is refused: findings are current state, and their history is the journal.

The command never writes. A status changes only through `private.vady_set_status`: the owner
moves a finding from any status to any other (the Telegram buttons, `owner:tg`; the admin screen's
`admin_vady_set_status`, `owner:admin`); an agent may only take an approved finding and close the
one in progress with a commit, and is answered `VADY_STATUS_CHANGED` with the current status when
the owner changed his mind.

### `npm run vady` — taking and closing a finding

The one command here that writes, and only a finding's status, through the edge function `vady`
(`/agent`), never through the database connection. The procedure is AGENTS.md, «Фіксимо вади».

```bash
npm run vady -- check <id>                           # may the work go on?
npm run vady -- take <id> [--as <label>]             # approved -> in_progress
npm run vady -- fixed <id> --sha <sha> [--note "…"]  # in_progress -> fixed
npm run vady -- token [--rotate]                     # make the agent's token, print its sha256
```

- Exit code `0` go on; `2` stop (the status is not what you think); `1` anything else.
- The actor is `agent:<label>`: `--as`, else `SOTY_VADY_AGENT`, else the first eight characters of
  the Claude session id.
- The address follows `ANALYTICS_DATABASE_URL` (the same project, or the local stack);
  `VADY_FUNCTIONS_URL` overrides it.
- The token is a file outside git (`~/Library/Application Support/Soty/vady/agent-token`, `%APPDATA%\Soty\vady\` on Windows), mode 0600. The database keeps its sha256 in
  `private.vady_settings.agent_token_sha256`; while that is empty every call is refused.

Output carries finding, space and catalog ids and failure codes; it has no names, addresses,
paths or URLs — a check that puts one into its evidence breaks that, so checks return ids and
closed codes only.

### `vady-listen` — telling the coordinator the moment «Фіксити» is pressed

`scripts/vady-listen.mjs` is a small local daemon (macOS, launchd) that holds ONE connection to the
database and waits. When the owner approves a finding (the «Фіксити» button, or the admin page), the
trigger of `20261231996920_vady_notify_approved.sql` runs `pg_notify('vady_approved', <finding id>)`;
the daemon reads that finding (one query) and sends the coordinator one line with `hc send`. It
**only reads**: it never writes, never changes a status, and has no secret of its own.

How it fits the agent flow («Фіксимо вади», AGENTS.md) — it replaces nobody:

1. The owner presses «Фіксити» → the status is `approved`, the Telegram card says «✅ Фіксимо».
2. The daemon announces it (id, class, owner line, since when, `npm run vady -- take <id>`).
3. The agent takes it (`take` → `in_progress`, the card becomes «🛠 У роботі»), fixes it as usual, runs
   `check` before every commit and `fixed --sha` after (the card becomes «✔️ Виправлено»).
   Nothing about that changes; a session that is told «фіксимо вади» still reads
   `npm run analytics -- vady --approved --json` and does not need the daemon.

Behaviour:

- **Connection.** The credential is `ANALYTICS_DATABASE_URL` from the environment or `.env` /
  `.env.local` of the working directory, as for `npm run vady`. It is the **session pooler** (port
  5432, see above) or a direct connection; both can `LISTEN`. The **transaction pooler (port 6543)
  cannot**: it accepts `LISTEN` and delivers nothing, so the daemon writes one log line and stays
  down. The read-only role can listen (`LISTEN` is allowed in a read-only session); nothing new is
  granted.
- **Reads.** On start and after every reconnect: one read of the findings in status `approved`.
  On a notification: one read of that finding. Idle: no query. While a finding waits there is one
  reminder timer: after 30 minutes it reads once and, if the finding is still `approved`, announces
  again — three announcements at most per approval. Nothing waiting, nothing sent.
- **Dead sockets and sleep.** TCP keep-alive on; `error` / `end` events reconnect; an in-process timer
  (no query) that finds the wall clock more than two minutes ahead (the Mac slept) reconnects and
  reads again. Backoff 1 s, 2 s, 4 s … up to 5 minutes.
- **Where the line goes.** `hc send <address> "<line>"`. The address is the one line of
  `/Volumes/LaCie/DevData/Soty/fleur/vady/fixer-address` (e.g. `t3s`), read at every announcement;
  when the file is missing, empty or its address is not in `hc ls`, the coordinator `t3f`.
- **Files.** State (what was announced, when, how many times): `~/.local/state/soty-vady-listen.json`.
  Log: `~/Library/Logs/soty-vady-listen.log`, rotated at 1 MB, three files; urls are never logged.

Install (a checkout that has the script AND the `.env`; the commands are run by the coordinator):

```sh
REPO=/Users/daynero/RiderProjects/AffSupport
mkdir -p ~/Library/LaunchAgents ~/Library/Logs ~/.local/state
sed -e "s|__NODE__|$(command -v node)|" -e "s|__REPO__|$REPO|" -e "s|__HOME__|$HOME|" \
  "$REPO/scripts/launchd/ua.soty.vady-listen.plist" > ~/Library/LaunchAgents/ua.soty.vady-listen.plist
plutil -lint ~/Library/LaunchAgents/ua.soty.vady-listen.plist
launchctl bootstrap "gui/$(id -u)" ~/Library/LaunchAgents/ua.soty.vady-listen.plist
launchctl print "gui/$(id -u)/ua.soty.vady-listen" | head -20
tail -n 20 ~/Library/Logs/soty-vady-listen.log     # «started», «listening»
```

Uninstall: `launchctl bootout "gui/$(id -u)/ua.soty.vady-listen"; rm ~/Library/LaunchAgents/ua.soty.vady-listen.plist`
(the state file and the log may stay). After changing the script: `launchctl kickstart -k
"gui/$(id -u)/ua.soty.vady-listen"`. Check by hand: set a finding to `approved` from the admin page
and the line appears in the coordinator's terminal within a second.
