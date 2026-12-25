# Soty — local tools for your files

Soty is a set of browser-controlled tools whose file processing happens in a local Soty application. The browser provides the interface; supported files stay on the user’s computer. Release artifacts are platform-specific, so macOS today and Windows later use the same compatibility and update protocol.

## Run

Developer requirements: macOS, Node.js 22+, and FFmpeg/FFprobe. Testers using the packaged app need none of these.

```bash
npm install
npm run build
npm start
```

The agent listens only on `http://127.0.0.1:43120`. Launching it does not open a page automatically; use **Open Soty** from its menu when the interface is needed. Development mode is `npm run dev` with the fixed `http://127.0.0.1:5173` origin.

### Isolated installable development build

Use one command when a feature must be tested through the real launcher or DMG:

```bash
npm run package:dev:dmg
```

For Intel macOS 13 or newer, use `npm run package:dev:dmg -- --arch=x64`.
The Intel app, ZIP and DMG live under `release/dev/x64/`; no argument keeps
the ARM target and its existing paths. Bootstrap approved standalone Intel
engines with the [Intel build quickstart](specs/049-macos-intel-support/quickstart.md).
An Intel cross-build verifies native slices, dependencies and deployment floors;
Intel runtime testing is first-user feedback under [the owner policy](specs/049-macos-intel-support/release-policy.md); automatic qualification and Apple trust remain required.

The command creates `release/dev/Soty Dev.app` and a timestamped DMG. It does
not change the product version, stable manifest, Git tags, GitHub Releases,
Supabase migrations, or Cloudflare deployment. Soty Dev uses bundle ID
`com.wishly.dev`, port `43130`, its own instance lock and
`~/Library/Application Support/Soty Dev`. Packaged development builds use a
local synthetic profile and compile analytics out, so they do not authenticate
against or write to production Supabase. They may run beside Soty Agent.

The verified Node, FFmpeg, FFprobe, whisper.cpp, Silero VAD, and corresponding
source archives are reused from the verified same-target production app
(`release/Soty.app` for ARM, `release/x64/Soty.app` for Intel), or from
`release/inputs/<arch>` when that app is absent. Override the source with
`DEV_RUNTIME_SOURCE_APP=/path/to/verified/Soty.app` when necessary.
Packaging refuses to rebuild while the target environment is listening;
finish its work and quit it first. The packager never stops another app.
After packaging Dev, run `npm run build:web` before production CSP/full verification.

Soty now uses Supabase Auth with Google OAuth for the hosted product, PostgreSQL profiles, RLS-protected first-party product analytics, and database-confirmed admin access. Copy `.env.example` to `.env`, then follow the beginner-friendly [Supabase and Google setup guide](docs/SUPABASE_SETUP.md). Real credentials are never committed; a missing or invalid browser configuration renders an explicit setup screen instead of starting with `undefined` values.

The Privacy Policy and Terms are baseline EN/UA drafts. The owner **must review them and set real `VITE_PRODUCT_OPERATOR` and `VITE_LEGAL_CONTACT_EMAIL` values before public launch**; the repository deliberately does not invent a company, address, or contact identity.

## Hosted closed test

Videos are still selected and processed exclusively through the local agent and never enter Cloudflare or Supabase. The hosted web app now uses Supabase only for authentication, profiles, consent, and privacy-filtered product analytics; the trusted `delete-account` Edge Function is the sole server-side account action. The current `wishly-app` Pages project uses Direct Upload, so pushing GitHub does not deploy it; the canonical production origin is `https://soty.pp.ua`. `PRODUCTION_SITE_ORIGIN` in `packages/shared/src/release.ts` and `PUBLIC_SITE_ORIGIN` in `config/production.env` are kept in sync by `npm run release:check`. The included `_redirects` supplies SPA fallback and `_headers` prevents a stale HTML shell while keeping hashed assets immutable. Environment and smoke-test steps are in [docs/PRODUCTION.md](docs/PRODUCTION.md).

Before packaging, obtain matching standalone Apple Silicon FFmpeg and FFprobe from a reviewed, reproducible distribution; record version, configure flags, license, source URL and checksums in `THIRD_PARTY_NOTICES.md`. Homebrew-linked binaries are rejected. Then run:

```bash
PUBLIC_SITE_ORIGIN=https://YOUR-PROJECT.pages.dev \
FFMPEG_BINARY=/approved/ffmpeg FFPROBE_BINARY=/approved/ffprobe \
FFMPEG_SOURCE_ARCHIVE=/approved/ffmpeg-7.1.1.tar.xz \
X264_SOURCE_ARCHIVE=/approved/x264-source.tar.gz \
DAV1D_SOURCE_ARCHIVE=/approved/dav1d-1.5.5.tar.xz \
npm run package:mac
npm run verify:package
```

All six variables are required; `scripts/package-mac.sh` aborts if any is missing. The package contains only the Agent workspace's production dependency closure; build, test, root, and web dependencies are never copied into the app. Release packaging also requires a clean committed worktree and refuses to overwrite an artifact with the same build identity. This creates the app and a versioned backup ZIP under the configured signing policy. The new trusted macOS release requires Developer ID signing, notarization and stapling; ad-hoc development output does not satisfy those gates. Run `npm run package:dmg` to create the versioned DMG and SHA-256 file shown by `npm run release:info`. Do not commit `release/`.

### Release and compatibility policy

`packages/shared/src/release.ts` defines product and tool contracts, while `apps/web/public/.well-known/soty/stable.json` is the platform-aware stable release manifest. Its optional localized `summary.en` and `summary.uk` fields provide the short text in the in-app release notice; omit `summary` for the generic maintenance message. The installable local app and hosted UI have separate build identities. Compatibility is checked per tool, not inferred from a connection or a matching marketing version, and a newer development build is never offered a stable downgrade.

When a new local build replaces the installed one, the running build enters update draining: it finishes the active batch, refuses new work, reports the pending target build, and only then restarts. An idle build can restart immediately. A web deployment may raise a tool’s minimum contract; incompatible tools are blocked before opening and explain installation or updating in a user-facing modal.

Use these rules for every published change:

1. Increment `PRODUCT_VERSION` and the monotonically increasing numeric `BUILD_NUMBER` for every published Agent build. Keep the build number to at most three period-separated integer components as required by macOS. A GitHub tag or asset is never replaced in place.
2. Increment `AGENT_API_VERSION` only for a breaking web/Agent contract change. Keep `MIN_SUPPORTED_AGENT_API_VERSION` and `MAX_SUPPORTED_AGENT_API_VERSION` at the actual range the web UI supports.
3. Update all workspace package versions to `PRODUCT_VERSION` and add a short localized release `summary` when the release introduces a user-visible feature. For maintenance releases, omit it to show the generic “Fixed some issues” message. `npm run release:check` verifies the identity, API range, tag, artifact URL, and manifests.
4. Follow [the canonical production runbook](docs/PRODUCTION.md) from the clean release commit, including exact-source packaged-beta verification and the normal release runner. Do not replace its gates with manual tagging, upload or deploy commands.
5. Follow [the release-channel guide](docs/RELEASE-CHANNEL.md): review the verified release on `next`, then promote those exact archived bytes only with explicit production authorization.

The packaged launcher opens the web UI bundled inside the same `.app` only when the user chooses **Open Soty**, so its UI and API contract are always atomic without interrupting app launch. The hosted page remains useful for onboarding and remote pairing. Before navigating to the loopback pairing endpoint, it must receive a valid unauthenticated Agent health response; an unavailable Agent leaves the hosted onboarding page visible instead of replacing it with a dead `127.0.0.1` URL. If it encounters an older Agent, it offers the bundled local interface immediately as a safe fallback; if it encounters a newer Agent, it asks to refresh the page instead of incorrectly requesting an Agent downgrade.

Starting with `0.2.0-test.1`, the launcher also watches the installed release manifest. When a newer `.app` replaces the running copy, it performs a version-aware handoff after active compression completes. Migrating from the legacy `0.1.0-test` build requires one manual quit because that old launcher predates the handoff protocol.

The new trusted macOS release requires Developer ID Application signing, hardened runtime, Apple notarization and stapling through `scripts/sign-mac-app.sh`. Once an installed build supports native updates, its update window downloads and verifies the package, asks once before installation, waits for accepted work and reopens the updated app. Older builds without that capability need the first trusted installer once. Routine instructions do not require removing quarantine or reinstalling after every update; see [the test guide](TESTER_GUIDE.md). Actual signed-package and A/B/C upgrade qualification remains required before this capability ships; a certificate or a small signing probe alone is insufficient.

Separate ARM and Intel packaging is implemented. Intel runtime testing is user-led; mandatory automated and Apple trust gates remain in the [acceptance matrix](specs/049-macos-intel-support/acceptance-matrix.md). No universal app is claimed. Follow [the canonical production runbook](docs/PRODUCTION.md) for every release; local packaging does not authorize publication.

## Daily use

### Finder image conversion

The packaged app embeds a Finder Sync extension. After enabling **Soty
Finder** once in macOS System Settings, right-click selected still images and
choose **Convert to** → **PNG**, **JPEG**, or **WebP**. Conversion runs in the
existing local Agent, produces collision-safe siblings beside the sources, and
does not open the browser interface. HEIC/HEIF can be decoded as input when the
bundled engine supports it, but is deliberately not an output target.

Soty Dev has a separate extension identity, service name, and a **Soty Dev**
suffix in Finder so it can be tested beside the stable extension. The internal
design and future video-action extension point are documented in
[`docs/FINDER_MEDIA_ACTIONS.md`](docs/FINDER_MEDIA_ACTIONS.md).

### Landing previews

Open **Landing Preview** and choose one catalogue folder. Soty scans it
recursively for folders whose root contains `index.html` or `index.htm`; once
that root is found, its internal files and nested folders are not added to the
navigation tree. ZIP files can sit at any scanned level and may contain one or
many landing roots. Nested archives and archive formats other than ZIP are
intentionally ignored in this first version.

Google Drive works through **Google Drive for desktop**: choose the mounted
Drive folder from Finder or Explorer exactly like any local folder. Reading a
cloud-only file lets Drive hydrate it through its normal filesystem provider;
Soty does not request Google credentials or use the Drive API. The system
folder picker is the reliable path. Dragging a folder also works when the
browser supplies its local `file://` URI; otherwise the UI asks the user to use
the picker.

Each landing is rendered in an isolated, bundled Chromium Headless Shell at a
1440 × 900 desktop viewport and stored as one or more validated WebP slices
that the viewer joins seamlessly. This preserves full resolution on long
pages without silently accepting an empty or viewport-only screenshot.
External HTTP, WebSocket, service-worker, and non-proxied WebRTC traffic is
blocked during the render, so a landing that depends on CDN-only assets can
show a warning or an incomplete local preview. Extreme dimensions are scaled
or bounded before they can exhaust memory.

The full-screen viewer provides a folder/ZIP tree, search, previous/next
navigation, keyboard arrows, fit-width, fit-page, 100% and custom zoom,
full-screen mode, and actions to open a folder source, reveal a ZIP, or open its
managed extracted copy. Viewer zoom, fit mode, and sidebar state persist while
switching landings and reopening the tool. **Refresh changed** fingerprints the catalogue and
reuses unchanged previews; **Refresh current** rebuilds one item; **Rebuild
all** forces a complete pass. If a refresh fails, the last successful preview
stays visible and is marked stale. **Clear cache** removes managed previews and
extractions only—source files are never changed.

ZIPs are inspected before extraction. Soty rejects encrypted archives,
symbolic links, absolute/parent paths, unsafe cross-platform names, unsupported
compression, excessive nesting, more than 50,000 entries, a file over 2 GB,
more than 5 GB expanded data, and suspicious compression ratios.

1. Keep the default **Optimal** mode for 30 FPS, CRF 26, and a 720p longest side, or open **Custom settings** for FPS, longest-side resolution, and CRF or target bitrate.
2. Optionally enable **Embed images into video**. Add one or more opening and final images, choose the final duration and cover, contain, or stretch adaptation, and enable **Replace existing** when prior static edges should be removed first.
3. Keep **Next to originals**, or use **Separate folder** for a native folder dialog.
4. Add videos with the native picker or by dropping files onto the drop zone.
5. Select rows with their checkboxes and choose **Compress selected**. Completed rows restart from their original source with the current settings. New videos can be added while the queue runs.
6. Use Cancel, Remove, Try again, Repeat, Clear finished, Show in folder, Open, or Show output folder as needed.

The app warns before adding an `_compressed` file or a duplicate already represented in the queue. The user can explicitly confirm either case.

### Image embedding

PNG, JPEG and WebP images are copied into Agent-managed local storage under opaque IDs; the UI never exposes their absolute paths. Opening and final pools appear in scrollable two-row grids. Every job draws one image from each configured pool without replacement; after all images are used, that pool refills. The opening image is exactly one frame at each job's final frame rate. The final image receives a frozen per-job random duration of 30–40, 40–50, or 50–60 minutes, or a validated custom duration. Either pool can be used independently.

Every image is adapted separately to the final dimensions of its video. **Fill and crop** preserves aspect ratio and center-crops, **Fit fully** adds a stable black background, and **Stretch** uses the exact frame dimensions. When **Replace existing** is enabled, Soty detects and trims static frame runs at the beginning and end before adding the new image segments. The remaining source, optional image segments, normalized 48 kHz stereo audio or generated silence, and compression preset are assembled in one FFmpeg filter graph and one H.264/AAC encode. There is no uncompressed intermediate video.

Starting a batch freezes its images, fit mode, encoding controls, and a separate random duration for every selected video. Later form changes cannot alter a queued or processing job. Embedded results use `_embedded_compressed.mp4` with the same collision-safe numbering as ordinary results. FFprobe validates the MP4, dimensions, frame rate, total duration, audio presence, and A/V duration before a job is marked complete.

### Video stitching

The Video Stitcher changes the photo screens at the edges of a video **without re-encoding the video**. It is a separate tool from the compressor and has no quality settings at all: the body's own packets are copied through, and only the screens are newly encoded.

Pick a video and a photo, and the tool decides what to do from what it finds: screens present, they are replaced; none present, they are added. Removing the screens is the one operation asked for explicitly. Whatever it decides is stated in one line before anything runs — what was found, and how long the result will be — and every boundary in that line can be adjusted without any of it being required.

Each screen is rendered to the source's own frame size, pixel format, colour range, audio parameters and video timescale, because the segments being joined have to agree. The long end screen is encoded at one picture per second: a single frame stamped with a long duration is faster still, but nothing can seek inside it, so thumbnails and scrubbing break. Silence is cut from a cached AAC bank by whole frames rather than re-encoded. The pieces are joined with FFmpeg's concat demuxer and `-c copy`.

Preparing a source's body — trimming the old screens and normalising its timestamps — happens once per video and is cached, so the second and every later photo against the same video is markedly faster. Where the old screens cannot be separated at an exact point, which is normal for creatives made before this tool existed, the single group of frames at the cut is rebuilt and the rest copied; a video this tool produced itself never needs it.

Every result is probed before it is handed over — duration, frame count, per-track durations, codecs, dimensions, pixel format — and a mismatch beyond one AAC frame plus one video frame fails the run and discards the file rather than delivering it. A source that cannot be served without re-encoding (not H.264, not AAC, a variable frame rate, an unsupported container) is declined by name, with the compressor named as the tool for that job; there is no silent slow path. Results follow the compressor's naming: an optional suffix, otherwise `_stitched` with collision-safe numbering, and "overwrite the original" replaces the source only after a verified success.

Measured on a 50-second 1080×1080 creative: about 4.8 s for the first touch of a file made elsewhere, about 1.1 s for every later photo on the same body, and about 0.25 s to remove the screens.

### Size estimates

New ready videos are estimated automatically, one at a time, by the local agent. The estimate uses short FFmpeg samples spread across the full timeline (including the beginning, 20/40/60/80%, and near the end), the exact per-job encoding snapshot, source audio information, and a small container allowance. Short videos may be sampled in full because that is both fast and more reliable. For embedded output, one short static-image encode supplies a separate static-video rate; dynamic video, static video, and audio/silence are then modeled independently instead of applying the source bitrate to 30–60 static minutes.

An estimate is explicitly marked with `Estimated` and `≈`; it is not a guarantee. The tooltip shows a likely range because CRF output depends on scene complexity. Starting real compression immediately stops automatic estimation first, so the real encode never waits for all estimates and the two FFmpeg workloads do not run together. While compression is active, a queued file waiting for an estimate has a compact priority button. It pauses the current FFmpeg encode without discarding progress, runs prioritized estimates in click order, then resumes that same encode. A prioritized request can be cancelled before or during its estimate. After compression, the factual before/after size replaces the forecast.

Each video shows source size, resolution, frame rate, bitrate, duration, and codec. Changing any custom encoding control clears ready-job forecasts and schedules a debounced recalculation. Results are cached locally using absolute path, file size, modification time, the complete encoding snapshot, and algorithm version. The cache is capped at 300 recent entries. Temporary sample files are removed after success, failure, cancellation, and agent shutdown.

### Compression modes

- **Optimal** (default): H.264 CRF 26, 30 FPS, a 720p longest side, copied audio when compatible, and controlled AAC 96k fallback.
- **Custom settings:** original or explicit FPS, original or explicit longest-side resolution, and one active rate-control method: CRF 16–35 or target video bitrate. CRF and bitrate are never sent together.

Scaling preserves aspect ratio for horizontal and vertical video, makes the calculated side even, and never upscales. Every mode produces an H.264 MP4 with yuv420p pixels and fast-start metadata.

## Design

The look is a system, not a per-screen decision: one token layer
(`apps/web/src/styles/tokens.css`), one component inventory
(`apps/web/src/components/ui/`), and one set of rules in
[`docs/DESIGN.md`](docs/DESIGN.md), with the craft reference behind it in
[`docs/DESIGN-PRINCIPLES.md`](docs/DESIGN-PRINCIPLES.md). A development build
serves `/design`, where every component and variant sits side by side.

## Files, state, and safety

Results use `name_compressed.mp4`, then `_compressed_2`, `_compressed_3`, and so on. FFmpeg receives `-n`, so an existing result is never overwritten. Originals are never modified or deleted.

Settings and queue metadata are stored locally at:

```text
~/Library/Application Support/Soty/state.json
```

Estimate cache: `~/Library/Application Support/Soty/estimate-cache.json`.

Managed image assets: `~/Library/Application Support/Soty/Images/`. A pre-rebrand `~/Library/Application Support/Local Video Compressor` directory is migrated automatically on the first launch of Soty Agent. Persisted image selections are revalidated when the Agent starts; missing or damaged assets are cleared and must be selected again. Disabling image embedding makes all stored selections inert.

Landing preview catalogue, screenshots, and safe ZIP extractions:
`~/Library/Application Support/Soty/LandingPreviews/`. This cache remains
available when a Google Drive source is temporarily offline and can be cleared
from Landing Preview without touching the source.

Closing or reloading the browser does not stop processing. Restarting the agent restores the queue; a job that was processing becomes **interrupted** and can be retried from the beginning. Partial output from an abrupt OS/process termination may remain on disk and is never overwritten; retry chooses the next safe filename.

Before starting, the agent conservatively compares free space in every relevant output folder with the original sizes. An obvious shortage produces a warning but never changes the originals.

Supabase sessions use the SDK's browser persistence and never enter the Agent.

The Agent's loopback copy of the app is a second origin, and therefore a second storage area: it cannot see the website's session. The website stays the only origin that signs in — one registered OAuth callback, one place a session lives — and the app asks it for a copy over `/auth/handoff`, which returns the session in the URL fragment and is accepted only when the request names this installation's own Agent origin. Signing in on the website is therefore enough for **Open Soty**, and signing out in the app stays signed out rather than being undone by the next automatic ask. No additional Supabase redirect URL is involved; deploy the web app before shipping an app build that expects the route.

Product analytics accepts only named events and an explicit property allowlist; it excludes filenames, local paths, media, thumbnails, transcription text, raw FFmpeg commands, full logs, Google tokens, IP collection, and device fingerprints. Failed analytics delivery is non-blocking and uses a bounded session queue.

## Local API

Every `/api/*` route requires a random 256-bit token. The token is issued only through the `/pair` redirect (production origin) or `/local` (bundled loopback UI), which place it in the page URL fragment; the browser reads it out of the fragment before the first render, so a page that opens on the sign-in screen does not lose it. It is minted once and kept in the Agent's own support directory at mode 0600, because a per-boot token silently unpaired every browser that already held one and made the user re-pair by hand after each restart. An unwritable directory falls back to a per-boot token: the Agent still starts and still pairs. The unauthenticated `/health` route exposes only readiness, release/API identity, instance start time, and busy state so the packaged launcher can perform safe handoff. CORS permits only the production page and fixed local development origin. Request bodies are structurally validated, encoding parameters are defined only in the agent, and every external process uses argument arrays with `shell: false`.

Finder actions use a separate `/native/media-actions/*` surface protected by a
different random token passed only from the native launcher to its child Agent.
These routes are not part of the browser contract.

| Method       | Path                                                           | Purpose                                                              |
| ------------ | -------------------------------------------------------------- | -------------------------------------------------------------------- |
| GET          | `/health`                                                      | Unauthenticated readiness probe used by the launcher                 |
| GET          | `/pair`, `/local`                                              | Redirect to the site with the session token in the URL fragment      |
| GET          | `/api/health`, `/api/queue`, `/api/diagnostics`                | Obtain current state and diagnostics                                 |
| GET          | `/api/events`                                                  | Live SSE queue snapshots                                             |
| POST         | `/api/files/select`, `/api/files/confirm`, `/api/files/upload` | Native selection, drop upload, and explicit warning confirmation     |
| POST, DELETE | `/api/images/:slot`                                            | Upload or remove one managed opening/final image                     |
| GET          | `/api/images/:id/content`                                      | Read an authenticated image preview by opaque asset ID               |
| POST         | `/api/settings`, `/api/output/select`                          | Compression/output settings and native folder selection              |
| POST         | `/api/queue/start`                                             | Start selected ready jobs as a sequential batch                      |
| POST, DELETE | `/api/jobs/:id/estimate-priority`                              | Queue or cancel an immediate size estimate during compression        |
| POST         | `/api/jobs/:id/cancel`, `/retry`, `/reveal`, `/open`           | Manage one job                                                       |
| POST         | `/api/queue/cancel-all`                                        | Stop every running and queued job of the visible tool at once        |
| POST, DELETE | `/api/jobs/remove`, `/api/jobs/:id`, `/api/jobs/completed`     | Remove selected rows or clear finished rows without deleting outputs |
| POST         | `/api/output/reveal`                                           | Open an available output folder                                      |
| GET          | `/api/transcription/state`, `/events`                          | Read compact transcription queue state and SSE status                |
| GET          | `/api/transcription/jobs/:id/document`                         | Fetch the local structured transcript sidecar on demand              |
| POST, GET    | `/api/transcription/jobs/:id/media/prepare`, `/status`         | Prepare or inspect a local browser-compatible preview                |
| GET          | `/api/transcription/jobs/:id/media`                            | Token-gated source/proxy streaming with HTTP Range                   |
| POST         | `/api/transcription/cancel-all`, `/api/landing/cancel-all`     | Stop the whole transcription or landing queue at once                |
| GET          | `/api/landing-preview/state`, `/events`                        | Read the persistent landing catalogue and live generation progress   |
| POST         | `/api/landing-preview/select`, `/open`, `/refresh`, `/cancel`  | Choose, scan, rebuild, or cancel a local landing catalogue           |
| GET          | `/api/landing-preview/landings/:id/image`                      | Stream one authenticated cached WebP preview                         |
| POST         | `/api/landing-preview/landings/:id/reveal`, `/open-extracted`  | Open the source or its managed safe ZIP extraction                   |
| DELETE       | `/api/landing-preview/cache`, `/catalogs/:id`                  | Remove managed cache data or a recent catalogue                      |

## Troubleshooting

- **Agent unavailable:** keep the `npm start` terminal open and reload the page.
- **Missing FFmpeg/FFprobe:** install with `brew install ffmpeg`, then restart.
- **Permission denied:** allow Terminal/Node access in macOS Privacy & Security and choose a writable folder.
- **Disk warning:** free space on the output volume. CRF output size cannot be predicted exactly.
- **Unsupported/damaged video:** the failed card remains retryable and the next queued file still runs.
- Technical diagnostics remain in the local terminal log; video contents are never logged.

## Current limitations

- Intel native runtime confirmation is post-release user feedback; target-specific Intel Dev packages are available to build locally. The historical ARM closed-test `.app` and DMG are ad-hoc signed, not notarized. Updating still uses manual replacement; native automatic installation is not claimed.
- One local agent and one FFmpeg encoding process at a time.
- Retry restarts a file from the beginning; there is no partial resume.
- Compression queue, settings, source paths, images, and estimates remain local JSON/Agent state. Only auth profiles, consent, and sanitized product aggregates are multi-user Supabase data. Source files moved after selection will fail clearly.
- “Show output folder” opens one relevant folder; jobs saved beside originals may span several folders, while each card can reveal its exact result.
