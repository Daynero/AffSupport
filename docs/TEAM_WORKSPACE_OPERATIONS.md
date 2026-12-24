# Team media workspace operations

This runbook covers the team workspace without deploying or mutating production. Treat a
connected Google Drive as customer storage: database recovery must never imply deleting,
moving, restoring, or replacing provider files.

## OAuth deployment gate

`DRIVE_OAUTH_MODE` is server-only, closed, and fail-closed:

| Mode                         | Local/isolated development                            | Canonical production origin                         |
| ---------------------------- | ----------------------------------------------------- | --------------------------------------------------- |
| missing, unknown, `disabled` | Refuse before transaction/provider/Vault side effects | Refuse before side effects                          |
| `testing`                    | Allowed only when every production signal is absent   | Refuse with `OAUTH_APPROVAL_REQUIRED`               |
| `verified`                   | Allowed                                               | Allowed after the normal identity/permission checks |

The canonical production signal is `PRODUCTION_SITE_ORIGIN` from
`packages/shared/src/release.ts`. `SOTY_SITE_URL`, the request origin, and the persisted
OAuth transaction origin are checked independently; any one matching production requires
`verified`. Changing the mode after OAuth start does not bypass the callback check.

Production may use `verified` with the non-restricted `drive.file` scope. Full Drive access
normally requires the restricted scope to complete Google's verification and security
assessment. Record the approval owner, project/client id, scope list, approval date, and next
review date outside this repository before a future release enables it. Never use `testing` on
the production origin.

On 2026-09-30 the operator explicitly accepted the unverified-app warning, lifetime OAuth
user cap (3/100 used at acceptance), and broad Drive access to restore recursive indexing.
`DRIVE_UNVERIFIED_PILOT_ENABLED=true` requests `drive.file` plus `drive` in production for
this pilot. It is disabled by default and does **not** set `DRIVE_RESTRICTED_SCOPE_APPROVED`.
Google publishing status must remain In production (not Testing). Readiness exposes
`unverifiedPilotEnabled`; the production gate accepts only this explicit opt-in or recorded
approval. Reauthorize the owner, then retry the existing root's initial sync. Do not delete
the connection or catalog. Disable the pilot by setting the flag to `false`; this narrows
future consent requests but does not revoke previously issued Google grants.

### Scope set (feature 011)

Storage connects under the non-restricted `https://www.googleapis.com/auth/drive.file` scope,
with the owner choosing the root in Google's own folder chooser. That scope needs no
verification review, shows no "unverified app" warning, and its refresh tokens do not expire
weekly. The restricted `https://www.googleapis.com/auth/drive` scope is available in isolated
beta when `DRIVE_RESTRICTED_SCOPE_APPROVED=true`. Production requests only `drive.file` until a
future release explicitly enables the restricted scope after Google's approval, except for the
explicit unverified pilot above; a deployment
flag by itself is not proof. Readiness reports `scopes`,
`restrictedScopeApproved` and `scopeGate`, and `npm run verify:team-production` refuses a
restricted scope without approval or explicit pilot acceptance, or a browser build without
`VITE_GOOGLE_PICKER_API_KEY` / `VITE_GOOGLE_PROJECT_NUMBER`. A space may hold more than one
picked folder (`team_drive_selections`); the root is always the first.

Google OAuth apps in Testing can issue time-limited refresh access. Treat `invalid_grant`,
revocation, expiry, and account-policy failures as `needs_reauth`; do not delete the catalog,
metadata, provenance, audit history, or existing Vault secret until replacement succeeds.

## Secrets and providers

Use the names in `supabase/functions/.env.example`:

- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`: Edge only.
- `RESEND_API_KEY`, `INVITE_EMAIL_FROM`: use a verified Resend sending domain. Invitation
  persistence is authoritative; provider failure leaves a visible retryable delivery state.
- `TEAM_DIRECT_ADD_MODE`: `disabled` by default. `testing` temporarily enables immediate
  addition of an existing confirmed Soty account after caller and database permission
  checks; it is not an invitation-delivery replacement for a public launch.
- `CATALOG_SYNC_SECRET`: named worker authentication only.
- `SOTY_SITE_URL`, `PRODUCTION_SITE_ORIGIN`, `DRIVE_OAUTH_MODE`: deployment gates, never
  credentials.

Before packaging, releasing, or deploying a production build that advertises Team Workspace,
run `npm run verify:team-production`. The gate inspects only Supabase secret names and the
deployed non-secret readiness result; it never reads or prints credential values. It requires
Google OAuth, Resend invitation delivery, and the catalog worker, and it requires the live
production OAuth mode to report `verified`. This strict gate is unchanged by the temporary
member pilot.

`npm run verify:team-member-pilot` and `npm run deploy:web:member-pilot` are separate narrow
paths for this explicitly labelled test. They require live
`memberOnboarding=direct_add_testing` and the matching public UI flag, but do not claim Google
Drive, Resend, catalog, or `fullProviderReady`. Never use the pilot command for a normal
production-readiness or Agent release decision.

### Temporary direct-member pilot mode

Use this only while the invitation sending domain is unavailable:

1. Set Edge secret `TEAM_DIRECT_ADD_MODE=testing` and build the web with
   `VITE_TEAM_DIRECT_ADD_MODE=testing`.
2. A manager enters the exact confirmed email of an already registered active Soty user.
   The user becomes a member immediately; unknown/unconfirmed/inactive accounts show a
   not-found message and nothing is created.
3. Verify `membership.direct_added` in the safe team audit and that the member list refreshes.
4. When Resend delivery is verified, set both values back to `disabled` and redeploy Edge +
   web. Existing memberships remain; the original invitation flow resumes unchanged.

The server setting is authoritative. The Edge function first uses the caller-scoped lookup,
then a service-only RPC rechecks actor permission, team state, duplicate membership and the
50-member limit under a lock. Never grant the service RPC to `authenticated`.

Local values belong in the ignored `supabase/functions/.env.local`; hosted values belong in
the verified isolated project secret store. Never place Google access/refresh tokens,
resumable session URIs, transfer tickets, Vault ids, or provider response bodies in browser
storage, logs, errors, audit targets, Realtime payloads, analytics, fixtures, or support
messages. Refresh tokens live only in Supabase Vault and are read through the narrow
service-only accessor.

## Root and reauthorization recovery

1. Confirm the caller is still owner and the team is active.
2. Revalidate the root by immutable folder id and live ancestry/capabilities. A rename or
   in-root move does not require reconnecting.
3. For `needs_reauth`, run the one-time OAuth flow and replace the credential atomically only
   after the new token and root proof succeed. Preserve catalog rows and provenance.
4. For an unavailable/trashed root, restore provider access or explicitly select and confirm
   a replacement root. Queue reconciliation; do not manufacture catalog success.
5. Detach only after explicit confirmation. Revoke outstanding transfer grants and stop new
   work; retain metadata, tombstones, provenance, and audit history.

My Drive uses no `driveId`. Shared Drive must carry its `driveId` and use the all-drives flags
for list/get/change/create/update calls. Cached parents and capabilities are display hints;
every write proves live source and destination ancestry and the relevant per-item capability.
Soty role removal does not revoke independent sharing configured directly in Google Drive;
show that warning during membership/root changes.

### Storage chip states (feature 011)

The header chip is the one place storage health is shown; it reads
`get_team_storage_health`, which composes exactly one state in this priority:

| State              | Meaning and the one action                                                                                                                                                                                                                                                                             |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `attention`        | Someone must act. `needs_reauth`, `root_missing`, `permission_lost` → owner reconnects or restores from the chip / storage settings; `sync_failed` → anyone who manages the space asks for a new scan; `quota` → free space, then check. The explorer is read-only meanwhile; nothing indexed is lost. |
| `disconnected`     | No connection (or `pending` / `unavailable`). Connect from storage settings.                                                                                                                                                                                                                           |
| `waiting_provider` | A sync job is backing off on `RATE_LIMITED` / `DRIVE_UNAVAILABLE` within the last 10 min. Not a failure; no retry is offered.                                                                                                                                                                          |
| `indexing`         | Some folder is not listed yet (`folder_indexed_at is null`) or the initial scan is running. Folders open as they land.                                                                                                                                                                                 |
| `preparing`        | Every folder is listed; provider thumbnails or landing renders are still pending.                                                                                                                                                                                                                      |
| `connected`        | Nothing pending; stamped with the last reconciliation.                                                                                                                                                                                                                                                 |

Analytics: `team_storage_attention { attention_reason }` once per reason change and
`team_previews_ready` when `preparing` ends — both from the web hook, never from the chip.

## Folder intake and local operation recovery (feature 026)

The Files action accepts individual files or a directory. On supported desktop browsers,
the directory chooser uses `showDirectoryPicker`; where that API is unavailable, a paired
agent may provide a picker-scoped native directory grant. A plain file input does not
preserve empty directories. If neither directory route is available, show the unsupported
state before creating any remote folders or uploads. Drag-and-drop keeps explicit empty
directories, multiple roots and relative paths; the destination is frozen when intake
starts. Enumeration is bounded to 1,000 files, 100 directories and depth 10.

The initiator's progress is local. Upload bytes come from confirmed transfer offsets;
folder creation and moves count confirmed items. A full transfer bar is followed by the
catalog check before success. Other members receive finished catalog changes through the
normal team subscription, not another member's percentage or group history. Progress
must add no cloud requests, writes, subscriptions or telemetry of its own.

IndexedDB holds only actor/team-scoped operation metadata: relative names, item states,
operation/idempotency IDs, destination and attempt. File contents, absolute local paths,
handles, resumable session URIs, grants and credentials remain out of the journal. After
reload, known operation IDs must be checked before retry. An unfinished upload requires
reselection and starts at byte zero with a new attempt even when path and size match; a
completed item is not repeated. Two tabs use a local ownership lease. Terminal metadata
expires after seven days and interrupted metadata after thirty; sign-out removes the
current actor's journal. If browser storage fails, recovery lasts only for that session.

Cancel stops new local scheduling and aborts active transfers; already confirmed provider
mutations remain and are reported as such. Closing a progress toast only hides that
notification. A failed catalog reread cannot turn an operation into success.

## Published limits

| Surface               | Limit/behavior                                                                                             |
| --------------------- | ---------------------------------------------------------------------------------------------------------- |
| Team members          | 50 active members; invitation validity 14 days                                                             |
| Catalog target        | 50,000 visible materials per team                                                                          |
| Transcript ingest     | bounded to 1 MiB at a valid UTF-8 boundary; explicit full/truncated/invalid/unavailable state              |
| Embedded editor       | complete valid UTF-8 `.txt` only, at most 1 MiB; `.srt`/`.vtt` remain read-only previews                   |
| Transfer range        | at most 32 MiB per permission-rechecked request                                                            |
| Browser full download | at most 100 MiB; larger files hand off to the compatible local agent                                       |
| Agent intake          | at most 100 GiB, with the selected tool's lower limit still authoritative                                  |
| Resumable upload      | 256 KiB alignment; session URI remains memory-only                                                         |
| Archive preview       | manifest only; at most 5 GiB total uncompressed and 2 GiB per entry, plus scanner ratio/count limits       |
| Transfer grant        | short-lived, purpose/team/actor/material/operation scoped, bounded uses, hashed at rest                    |
| Folder tree (011)     | one call, at most 10,000 folders per space (`TREE_TOO_LARGE` above that); pages of 200 rows keyset-ordered |
| Reconciliation (011)  | every 5 minutes per connection, root first; `last_reconciled_at` is what the chip shows                    |
| Thumbnail session     | team-bound grant, 15 minutes, at most 5,000 uses; provider thumbnails cached in `team-thumbnail-cache`     |
| Preview warm          | cron `*/5`, bounded slice per run; a provider refusal marks the row `unavailable` with a reason            |

Only complete valid TXT content can be edited. Transcript/search text must never enter
Realtime, analytics, audit, logs, error details, or provider diagnostics. SRT/VTT preview is
sanitized cue text, never HTML. A source identity change returns `SOURCE_CHANGED`; the user
must reload or create a distinct version. Exact replacement is a separate confirmed action
requiring both upload and edit permission. Trash is recoverable only within current Drive
retention/admin policy; direct provider purge cannot be guaranteed recoverable by Soty.

## Shared landing preview cache

Team landing previews are WebP segments stored under the connected root in the hidden
`.soty/landing-previews/<material-id>/<render-id>/<preset>/` namespace. The catalog sync worker
must never classify or ingest `.soty`; it walks ancestry before ingestion and tombstones any
historical rows that predate this exclusion. The render pointer table is deliberately absent
from `supabase_realtime`, and browser/agent responses contain only short-lived, segment-bound
grants — never the hidden Drive folder id or path.

Creating a render requires a paired local app with the current `teamWorkspace` contract. The
app downloads the source through a scoped, permission-rechecked range grant, uses the same
`LandingPageRenderer` as the standalone landing previewer, uploads bounded WebP segments
through another scoped relay, and closes its temporary preview in `finally`. Viewing an
already-ready render does not require a running local app. A team can also be opened in the
standalone previewer: the signed-in web app enumerates the view-gated team catalog, mints
segment grants, and the local app copies only verified WebP bytes into its private cache; grant
URLs are never persisted.

Every render row records the source version/checksum plus the renderer fingerprint. Commit is
atomic only if that identity still matches the current material. Catalog replacement/deletion
first marks matching rows stale and clears their artifact pointers, then trashes the returned
hidden artifact roots. If cleanup is interrupted, the row remains non-ready, so stale bytes can
never be presented as current; retry the next reconciliation cycle rather than restoring the
pointer manually.

The Drive-write trade-off is intentional: co-locating previews with the connected source avoids
a new storage provider, bucket policy, credential, and retention system. It does mean the
connection needs child-list/create/update/trash capabilities for the hidden namespace and the
customer may observe `.soty` with a tool that displays hidden folders. Do not rename, move, or
hand-edit this namespace. To recover, re-run catalog sync and re-render affected landings; never
manufacture `ready` rows or paste provider ids into SQL.

## Safe failure and reconciliation

- Every Drive mutation is an idempotent saga: authorize, reserve, perform, verify, commit the
  catalog/audit result, then report success.
- A provider success followed by database failure stays non-terminal until reconciliation
  verifies the exact provider result. Retry with the same idempotency key; never start an
  implicit replacement.
- Permission loss, root escape, stale source, grant expiry/use exhaustion, agent mismatch,
  provider outage, and cancellation are typed outcomes. Do not log provider bodies.
- On shutdown/update drain, refuse new team tasks, cancel bounded local work, and clean only
  temporary agent directories. Never kill another active Soty Dev process.

## Membership and content lifecycle (010)

Four `security definer` functions complete the lifecycle the earlier specs left open. All
follow the 001 template — `set search_path = ''`, fully-qualified names, permission checks
through the existing membership helpers, an audit row per mutation, `grant execute` to
`authenticated` only.

- `leave_team(p_team)` — a non-owner ends their own membership. Same row-level effect as
  `remove_member`, authorized on _self_. An owner is refused with `OWNER_TRANSFER_REQUIRED`:
  a space cannot be left without one. Returns the standing
  `EXTERNAL_DRIVE_ACCESS_REMAINS` warning, because leaving does not touch Google Drive's own
  sharing ACL — if that access must go, remove it in Drive. Audit: `membership.left`.
- `delete_draft_team(p_team)` — closed since 20270309120000: nobody may call it, a draft goes
  through `delete_space` and its week like any other space. What it did: an owner discards a space
  that never completed setup.
  "Draft" is a server fact, stricter than the lobby's presentation: a team that has **ever**
  had a drive connection row, including a detached one, is refused with `TEAM_NOT_DRAFT`.
  Audit: `team.draft_deleted` — see the retention note below.
- `delete_team_task(p_team, p_task)` — hard-deletes a task and its attachment links for a
  caller with the `edit` permission. The attached materials are untouched. Audit:
  `task.deleted`, carrying a title snapshot.
- `list_team_trashed_materials(p_team, p_limit, p_before)` — the read behind the trash view.
  `view` permission, newest first, keyset-paged on `trashed_at`. Restore still goes through
  the existing `drive-ops/restore`; Google Drive's retention decides how long that works.

Two error codes joined the registry. `TEAM_NOT_DRAFT` is new. `OWNER_TRANSFER_REQUIRED` is
not — `remove_member` has raised it since 001 while only the Edge Function's longer spelling
(`OWNERSHIP_TRANSFER_REQUIRED`) was registered, so the raised code fell through every
consumer's mapping as unknown until now.

**Audit retention caveat.** `team_audit_events.team_id` is `on delete cascade`, so the
`team.draft_deleted` row does not outlive the team it records. It is written anyway, so the
mutation path is uniform and a future retention change (a nullable team reference, an archive
sink) picks it up without touching the function. Giving draft deletions a durable trail is a
retention change, not part of this feature.

## Background library processing (010)

The library batch belongs to the entered space, not to the dialog that starts it. The claim
loop runs in a space-level provider: `claim → context → heartbeat → complete/fail`, unchanged
on the server side. What changed is who holds it.

- Closing the batch window does nothing to the run. Progress stays visible as a chip in the
  workspace header, and the completion summary arrives whether or not the window is open.
- Stopping is explicit and confirmed. It releases the in-flight attempt and leaves the rest of
  the queue intact for a later run.
- Leaving team mode (or closing the tab) releases the active lease. Expired leases remain
  reclaimable by design, so an abandoned tab costs at most one lease TTL.
- A partly-failed batch never reports as success: the summary counts failures and names the
  files, so a silent partial is not possible.

Use `specs/001-team-media-workspace/quickstart.md` for the isolated V1–V9 validation matrix
and `supabase/migrations/ROLLBACK.md` for reverse-order development recovery. Neither document
authorizes a production migration, deploy, release, or destructive rollback.
