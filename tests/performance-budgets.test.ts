import { readdirSync, readFileSync, statSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { describeRequiring, requirePath } from './support/requires.js';
import { exclusiveLazyRouteAssets, sumAssetBytes } from '../scripts/lib/lazy-route-assets.mjs';

/**
 * A budget for what the browser has to download before anything works.
 *
 * Ratcheted rather than fixed, for the same reason coverage is: an absolute
 * target invented now would either be met on the day it was written and never
 * again, or missed on the day it was written and ignored forever. What this
 * catches is the ordinary way a bundle grows — a library added for one screen
 * and paid for on every screen, by everyone, on every visit.
 *
 * Sizes are gzipped, because that is what actually crosses the wire, and a
 * comparison in raw bytes would swing on whitespace.
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ASSETS = path.join(root, 'apps/web/dist/assets');
const BASELINE = path.join(root, 'performance-baseline.json');
const DIST = path.join(root, 'apps/web/dist');
const MANIFEST = path.join(DIST, '.vite/manifest.json');
const ACCOUNTS_BEFORE = path.join(
  root,
  'specs/038-unified-accounts/reviews/bundle-budget-baseline.json'
);
const FEATURE_045_COMPARISON = path.join(
  root,
  'specs/045-catalog-r2-images/bundle-budget-comparison.json'
);
const FEATURE_053_COMPARISON = path.join(
  root,
  'specs/053-bulk-launches/reviews/bundle-budget-comparison.json'
);
const BATCH_ROUTE = 'src/team/launches/LaunchBatch.tsx';
const ACCOUNT_ROUTE = 'src/team/accounts/AccountSpace.tsx';
const LAUNCH_ROUTE = 'src/team/launches/LaunchSpace.tsx';
// Explicit feature 038 allowance: unified finance/runs, archive and library drag
// interactions are downloaded only upon entering Accounts. This revises route
// budget accounting; it does not claim the complete application became smaller.
const ACCOUNTS_INCREMENTAL_ALLOWANCE = 56_000;
// Owner approved 2026-11-09 for 049 installer choice (measured 80 009).
const ACCOUNTS_EXCLUSIVE_CEILING = 81_000;
// 2026-12-07 (perf/launch-ux): the quick-catalogs dialog left the Launch root for the launch
// editor's chunk (25 609 -> 19 439 B, first file unchanged). Ratcheted down to keep that.
const LAUNCH_ROOT_CEILING = 21_000;
// Same day, same branch: pasting several links, the Generate shortcut, the catalog check warmed
// before it, the batch's remembered choices and the «waiting for your computer» state. Launch
// graph 90 358 -> 92 123 B against the same base; no new dependency.
// Remove at the next re-baseline of the launch graph: fold it into LAUNCH_EXCLUSIVE_CEILING,
// or drop it as soon as the graph fits under the ceiling without it.
// 2026-12-08: the «stopped after a week of silence» state on a4cdeaf8: Launch graph +102 B,
// shared code (its text) +171 B. Both allowances are the measured size plus 32 B.
const PERF_LAUNCH_UX_ALLOWANCE = 1_934;
const PERF_LAUNCH_UX_SHARED_ALLOWANCE = 203;
// 2026-12-08: future/after-1.8 at a4cdeaf8 is over both ratchets on its own: Launch graph
// 92 315 B (+24), shared code 259 751 B (+51). The Launch excess came with 16d4df63 (restitch
// computer wait and the base merged into it); the shared one was not split by merge.
const BASE_A4CDEAF8_LAUNCH_ALLOWANCE = 24;
const BASE_A4CDEAF8_SHARED_ALLOWANCE = 51;
// 1.8.2 (2026-12-09): the fixes of fix/1.8.2-bugs merged over future/after-1.8, measured on the
// release head against 2a8711aa: Launch graph 92 416 -> 94 618 B, shared code
// 260 065 -> 265 349 B (111 B of that base was already over on its own). No new dependency.
// Approved for the release by its coordinator; to be cut back after it.
// Margins: Launch 32 B. Shared 256 B, because the commit sha is built into the web and a
// different sha alone moved this figure by about 60 B either way (three builds of one source).
// 2026-12-11, owner approved («Так»): +2 100 B Launch and +5 500 B shared on top, for the
// personal settings, the launch draft merge and the catalog flow package (integ 6ede9344:
// Launch graph 96 475 B, shared code 270 830 B; launch-chunk cuts a99e0332 already taken).
// To be cut back at the next re-baseline of the launch graph.
const RELEASE_182_LAUNCH_ALLOWANCE = 4_301;
const RELEASE_182_SHARED_ALLOWANCE = 11_151;
// 2026-12-12, material tags (the owner's feature: tags replace the colour dots, shown in every
// picker and search): shared code +2 999 B over release/1.8.3 (measured 273 635 against the
// base's 270 636; the colour dot code already leaves). The budget counts every chunk, the
// lazily loaded tag menu (741 B) included, so making code lazy cannot buy it back; what remains
// is the tag store with its realtime reads, the chip display, the menu, the selection act, the
// settings block and the contract's decoders. Launch graph +72 B, inside its margin. Margin
// 256 B, for the sha built into the web. To be cut at the next re-baseline.
const MATERIAL_TAGS_SHARED_ALLOWANCE = 2_790;
// 1.8.6 (2026-12-13), owner approved raising the shared limit: the candidate measures 285 261 B
// over the 053 base against 273 895. Most of it shipped before: release/1.8.5 already measured
// 282 225–282 301 B (this check needs a built site, so only CI on main and pull requests ran it).
// The rest is 1.8.6 itself, mainly the automatic page reload (+1 816 B). No new dependency.
// The measured excess (11 366 B) plus 384 B for the sha built into the web. To be cut at the
// next re-baseline.
const RELEASE_186_SHARED_ALLOWANCE = 11_750;
// 2026-12-12, owner approved («Підняти»): auto-inserts (PR #23), +29 000 B shared. Measured
// 299 516-299 718 B against the 271 105 B ceiling: the /inserts page with its timeline editor
// and caption drawing (a lazy chunk, loaded only when the page is opened), the planner from
// packages/shared, the new locale strings and the home tile. No new dependency.
// 2026-12-12, owner approved again («Підняти»): the polish pass on the same page (undo per
// drag, redo and shortcuts, timeline zoom, cover hook on the timeline, confirm before a paid
// plan is discarded, stage progress, agent states), +6 000 B. Measured 305 237 B against the
// 300 105 B ceiling; still no new dependency.
// 2026-12-13, owner approved a third time («Підняти»): inserts move into the space's «Студія»
// tab (tool registry, studio list) and the voiceover's transcript is reused from and saved to
// the space, +1 400 B. Measured 307 154-307 284 B against the 306 105 B ceiling; no new dependency.
// 2026-12-13, owner approved a fourth time («Так, обидва»: merge 1.8.5 and raise to 38,5 КБ):
// one root folder walked recursively into path-named groups, the plan answering folders by
// number, accurate refund messages, the always-visible «Студія» tab with its lock question and
// the studio's redesign (one settings card, one transport bar, the tool cards). Measured
// 314 188 B against future/after-1.8's own 281 545 B: +32 643 B; no new dependency.
const FEATURE_INSERTS_SHARED_ALLOWANCE = 38_500;
// 2026-12-17, the Studio rebuilt (087): raised on its coordinator's word to what the branch
// measures. Shared code is 387 955-389 303 B over the 053 base against a 324 145 B ceiling. Of the
// 65 158 B excess, 12 562 B was there before 087 (at e513bee1: the timeline of 085, end videos,
// public links, the load meter); the rest is 087 itself: the library, montages kept on the server,
// export without a window, subtitles split by meaning. Nearly all of it is the Studio's own chunk,
// loaded only when the Studio opens; the sheet every page loads grew by 2.9 kB. No new dependency.
// Launch graph 96 915-97 106 B: up to 42 815 B over the 053 base against 42 459, the tighter of its
// two checks. +278 B of it came with the end videos, +58 B with 087.
// Both are the worst of 32 builds of one source, counted by two Node versions: the commit name
// alone moves shared code by 600 B and the Launch graph by 110 B, and Homebrew's Node (another
// zlib) counts the Launch graph about 80 B smaller than the official one CI runs. Margins over
// the worst: shared 392 B, Launch 124 B. To be cut at the next re-baseline.
const FEATURE_087_SHARED_ALLOWANCE = 65_550;
const FEATURE_087_LAUNCH_ALLOWANCE = 480;
// 089 (tasks polish): a launch knows its task. The Launch graph grew by about 0.9 kB with it — a
// pack of quick catalogs is named after its task, the pack's menu opens that task, a quick launch
// from a task's file links its catalogs back (`linkTaskWork`), and a launch creates a task. All of
// it runs in Launches, so neither a lazy chunk (the graph counts its lazy children) nor a shared
// module (only Launches would import it) takes it out. The hidden assignee filter went first
// (d851930bb, about -150 B); the graph then measured 97 708 B against 97 439, 269 B over. The
// rest of the 700 B is the noise between builds of one source named above (110 B by the commit
// name, 80 B by the Node version) and no more. To be cut at the next re-baseline.
const FEATURE_089_LAUNCH_ALLOWANCE = 700;
// 091 (catalog polish, US6), 2026-12-21: the quick-catalogs window chooses what a new catalog
// updates and when — the «Оновлення» row (toggles and the schedule), its rules, the hook that
// reads the space's defaults once, and the `updateProfile` key in the creation request. It is
// code of the window that already is the Launch graph's first screen, so it cannot be lazy (the
// graph counts its lazy children anyway), and nothing but Launches imports it; the toggles and
// the schedule picker it reuses from the catalog manager sit in shared chunks already. Measured:
// the graph 97 708 -> 99 672 B, +1 964 B, after the row was cut once (99 842 -> 99 674). The
// rest is build noise, under 200 B. The owner of the budget allowed a separate allowance with
// the number once holding the line failed (orchestrator, 2026-12-20; budget owner, 2026-12-21).
// To be cut at the next re-baseline.
const FEATURE_091_LAUNCH_ALLOWANCE = 2_150;
// 096 (launch polish, wave 4), 2026-12-21: the launch card names the task the launch was made
// from and gives two ways out of it, «Відкрити завдання» and «Показати в теці» for the creative,
// shown only when the link exists. It is the card of the Launch section's own list, so it is in
// the Launch graph by construction and nothing else imports it; Launches is not the space's
// first screen. Measured in CI on f043cbb1c: the graph over the 053 base 45 532 -> 45 992 B on
// macOS (45 983 on Windows) against 45 789, 194-203 B over; the exclusive graph 99 823 ->
// 100 283 B against 100 289, 6 B under. The same wave had already cut 1.9 kB from the graph and
// 6.6 kB from the section's root chunk, so what is left to cut is the function itself. 350 B is
// the 203 B measured plus the 80 B spread between Node versions and the build's own noise.
// To be cut at the next re-baseline.
const FEATURE_096_LAUNCH_ALLOWANCE = 350;
// 086 (end videos), 2026-12-21: the tail pool's encoder, mediabunny, in a chunk of its own
// (`tail-media`, 123 104 B). Lazy and off every first screen: ProtectedSoty -> AdminPage ->
// admin/TailVideoPanel -> api/tail-pool.ts `prepareTailVideo` -> `await import('./tail-media')`,
// which runs only when an administrator picks a video to upload to the pool; neither the space's
// direct entry nor its section warm-up reaches it. The budget counts every chunk, so laziness
// cannot buy it back; this allows that chunk and nothing else — the tail pool's admin panels in
// ProtectedSoty (about 4.5 kB, loaded with every signed-in page) stay charged. Margin 396 B: the
// chunk carries no commit name, but this machine's Node (Homebrew zlib) counts gzip a little
// smaller than CI's. To be cut at the next re-baseline.
const FEATURE_086_TAIL_MEDIA_SHARED_ALLOWANCE = 123_500;
// 088 (replace inserts), 2026-12-21: its lazy part, 22 363 B measured on eaa32b27d against the
// 087 allowance's base (3bd7ae521) — each module's share of its chunk's gzip; the window's
// stylesheet counted whole. The «Replace inserts» window (catalog-updater/CatalogUpdaterDialog
// renders LazyCatalogReinsertWindow, a `lazy()` import, only once the window is opened: 4.5 kB
// and its 938 B sheet), the version maker (reinsertQueue.ts imports inserts/reinsertVersion,
// which imports reinsert/version, only while a version is being made: 2.9 kB), and the Studio's
// inserts tool (InsertsPage, clips, job, foundMemory, project, usePaidStep, ReinsertPage: about
// 12 kB, loaded by studio/tools.ts when the tool is opened). None of it is on a first screen or
// in the section warm-up; 088's 6.2 kB on the space's first screen (the reinsert queue in
// catalogRowState, the Studio seed) and 1.2 kB in the warm-up stay charged. Margin 437 B for
// the split by share and the Node/zlib difference. To be cut at the next re-baseline.
// 088, 2026-12-21, after 0b9e81119: the reinsert queue left the first screen too. Its chunk
// `reinsertQueue` (3 975 B gzip, the queue and useCatalogReinsert) is reached only through
// `import()` in catalog-updater/reinsert/useCatalogReinsert.ts:30 (loaded when a replacement
// starts) — and the Studio's seed chunk (`studio/seed`, 457 B) through `import()` in
// materials/MaterialActionHost.tsx:323; neither is in the
// static closure of index + ProtectedSoty + TeamSpace + WorkspaceShell + ExplorerShell (checked
// in the build manifest: both are dynamic entries). 4 432 B measured as whole chunks, all of it
// 088's own code; margin 468 B. To be cut at the next re-baseline.
const FEATURE_088_LAZY_SHARED_ALLOWANCE = 27_700;
// 086 (tail-video admin panels), 2026-12-21: 5 500 B measured against 087's base — tail-pool.ts
// (api), TailVideoPanel and TailCopiesPanel, plus shared/tail-copies, each module's share of its
// chunk's gzip. Since ProtectedSoty renders AdminPage through a `lazy()` import
// (ProtectedSoty.tsx: `recoverableLazy(() => import('./pages/AdminPage'))`, shown only at /admin),
// these modules are imported by nothing but AdminPage and load only when an admin opens /admin;
// no first screen and no warm-up reaches them. Margin 500 B for the split by share and the
// Node/zlib difference. To be cut at the next re-baseline.
const FEATURE_086_ADMIN_LAZY_SHARED_ALLOWANCE = 6_000;
// Idle warm-up chunks (089 tasks, 088 inserts), 2026-12-21: about 7 600 B (089: TaskSpace,
// TaskFilterField, TaskDateFilter 6.4 kB; 088: StudioSection and the inserts it pulls 1.2 kB —
// each module's share of its chunk's gzip, measured against 087's base). They are the
// section chunks WorkspaceShell fetches once the explorer is up: SECTION_PRELOAD (the
// `recoverableLazy(...).preload` of taskSection and studioSection, WorkspaceShell.tsx:139) is
// called from the 600 ms idle timer (:583) and from the hidden section warm-up that waits for
// requestIdleCallback (:620-:639). The first screen does not wait for them: the explorer renders
// without them and a press on the tab finds the code already loaded. Idle warm-up counts as
// lazy — orchestrator's decision 21.12. Margin 400 B for the split by share and the Node/zlib
// difference. To be cut at the next re-baseline.
const FEATURE_WARMUP_LAZY_SHARED_ALLOWANCE = 8_000;
// 091 (catalog polish), 2026-12-21: the part of 091 that sits in the catalog manager's lazy chunks —
// `CatalogUpdaterDialog` (41.6 kB gzip, 20 files with its private chunks) and `CatalogImageImport`
// (18.6 kB): dynamic entries behind LazyCatalogUpdaterDialog / a lazy() import, outside the static
// closure of index + ProtectedSoty + TeamSpace + WorkspaceShell + ExplorerShell and outside
// SECTION_PRELOAD (checked in the build manifest). Only 091's growth is allowed, not the chunks:
// the manager and the image import existed before. ESTIMATE from git, not a measurement: since
// 3bd7ae521 the manager's files outside reinsert/ gained a net 784 lines of about 13 400 (about
// 5.8 % of the chunk set's 82.6 kB = 4.8 kB); CatalogImageImport.tsx is unchanged since then.
// Set below the estimate on purpose. To be cut at the next re-baseline.
// Wave 5 («Change content», f118e006d…5a3c95ab1, in the line at 7a08a826b), MEASURED: two builds
// on one machine, chunks paired by their manifest names, gzip -6. New lazy chunks: the window
// `CatalogContentWindow` 4 513 (a dynamic entry, imported only by the manager), the store, history
// and summary the manager and the window share (`catalogContentSummary` 4 825 + css 458), the row
// state split out of the manager (`catalogRowState` 2 436), `CatalogWindow` 511 + css 691 = 13 434.
// The chunks that gave code up: the manager −2 220 and its css −711 (the cell editor is gone),
// `useCatalogReinsert` −2 258, `ProductCatalogMenuDialog` −179 and its css −691 = −6 059. Net
// +7 375, every one of them outside the static closure of index + ProtectedSoty + TeamSpace +
// WorkspaceShell + ExplorerShell (checked in the manifest). The first screen got 206 B of it
// (`copyCatalogAddress`) and the dictionaries lost 117 B. Allowed: 7 400.
const FEATURE_091_LAZY_SHARED_ALLOWANCE = 10_900;
// 087 (Meta uploads), 2026-12-21: the «Заливи» section, 3 832 B gzip measured on 4d0618641 —
// UploadSpace (1 825), MetaConnectPage (1 163), uploads/client (844). All three are dynamic
// entries (WorkspaceShell.tsx: `uploadSection = recoverableLazy(import('../uploads/UploadSpace'))`),
// and the section is left out of both warm-ups (the SECTION_PRELOAD idle loop skips 'uploads', and
// so does the hidden-section queue): an owner's pilot, loaded when its tab is pressed. All of it is
// 087's own code, so the whole chunk set is counted; margin 168 B. To be cut at the next re-baseline.
const FEATURE_087_UPLOADS_LAZY_SHARED_ALLOWANCE = 4_000;
// 092 wave 3 (command palette), 2026-12-21: 9 252 B gzip measured on 4d0618641 — PaletteHost
// (6 912, palette, shortcut sheet) with its private chunk (2 128) and sheet. A dynamic entry,
// `paletteChunk = recoverableLazy(import('../palette/PaletteHost'))` (WorkspaceShell.tsx:138), fetched
// by `paletteChunk.preload()` in the 600 ms idle timer (:632); the first screen does not wait for it
// (the key registry and the listener stay in the shell, as shared chunks used once). Idle warm-up
// counts as lazy — orchestrator's decision 21.12. Margin 348 B. To be cut at the next re-baseline.
const FEATURE_092_PALETTE_WARMUP_ALLOWANCE = 9_600;
// 088–092 first screen of a space, 2026-12-21. NOT a re-baseline: the 053 base stays. Decided by
// the budget owner 21.12, mechanism approved by the orchestrator (one allowance, exact number, own
// commit). The first screen of a space is 84.9 kB smaller than before this work (1 022 364 -> 937 434
// gzip): the sum grows with new code, the screen does not wait for it. The reference is CI; this
// machine's Homebrew Node reads about 2.5 kB more, so a local «red by about 1 kB» is not a regression.
// Make-up (kB gzip, «estimate» = from line counts / BUDGET.md shares, not a module-level measurement):
//   090 Explorer           ~14.0  estimate: 6.7 wave 1 (menu with submenu, selection panel) + ~12 wave 2
//                                 (a click selects, keyboard, honest endings), minus 4.7 moved to
//                                 FEATURE_090_LAZY_ALLOWANCE on 2026-12-21
//   092 shell               ~6.0  estimate: read cache, history, «not found», key listener
//   089 Tasks                2.0  estimate: filters and links in the list
//   088 reinsert             ~1.8 estimate: what stays on the first screen
//   091 catalogs             ~0.5 estimate: chip state and address
//   auth 1.8.6               1.2  estimate
//   dictionaries uk/en      ~4.0  estimate: every key grows them
//   CSS                     ~3.4  estimate
//   not attributed          ~7.0  estimate: shared chunks without module maps
// Shrinks when 090 moves the selection panel and the background menu behind lazy(): move the bytes
// to a lazy allowance then, do not keep both. To be cut at the next re-baseline.
// Cut 2026-12-21 (202a18673, 023357330, 98edb8c86, 9bcea28d6): lucide icons into two chunks (64 -> 2
// files); the `space-core` group (44 small modules of the space's first screen into one chunk); 63
// dictionary keys nothing referenced; the viewer's header actions back in the static import. Measured
// at head 023357330 with this allowance at 0, headroom over the old 39 200 of the four soft sums:
// shared/existing over 053 base 9 597 B; growth from clean 045 base 11 271 B; shared/existing vs
// recalculated ratchet 11 425 B; total vs ratchet 10 972 B. New number = 39 200 - 9 597 (smallest)
// + 3 000 (local Node reads 1.3-2.5 kB more than CI; builds of one commit differ by up to 600 B),
// rounded up to 100 = 32 700.
// Cut again 2026-12-21 (afternoon), after 9ef75149f (app-entry and space-small groups), bb1e412af
// (the «Process» window lazy) and the commit that adds team/explorer/compressPlan and
// team/library/LibraryProcessingProvider to space-small. Measured with this allowance at 0 (the
// other allowances unchanged): the tightest sum, shared/existing over the 053 base, is over its
// ceiling by 10 688 B at f981f3d4c and by 11 618 B at 9e8c31577, the head this is pushed on (the
// 16:00 pushes of 21.12 — the doors between the two settings, the referral row, the guides' row —
// added 930 B; the other three sums there: 9 944, 9 790, 9 967). New number = 11 618 + 3 000
// (local Node reads 1.3-2.5 kB more than CI; builds of one commit differ by up to 600 B), rounded
// up to 100 = 14 700; the local headroom of the tightest sum is 3 082 B. To be cut at the next
// re-baseline.
const FEATURE_088_092_FIRST_SCREEN_ALLOWANCE = 14_700;
// 090 wave 3 (ff463f8ec), 2026-12-21: the Explorer's selection panel and the menu of the empty
// place left the first screen — ExplorerSelection 3 924 B (fetched at the first pointerdown or
// keydown in the Explorer) and ExplorerBackgroundMenu 842 B (at the first contextmenu or hover),
// measured by their author, gzip. The same bytes, moved here from the first-screen allowance
// above (43 900 -> 39 200), as its note asked: lazy bytes under a lazy name, not kept twice.
const FEATURE_090_LAZY_ALLOWANCE = 4_800;
// 094 (the knowledge guide: pins, popover, the atlas), 2026-12-21. Measured by its author with a
// sourcemap attribution, gzip (d30fe32ec, +18.9 kB in all):
//   lazy, ~14.3 kB — fetched after the idle read of the person's guide state and only when
//     there is something to show, or by an action: core 4 561, KnowledgeLayer 2 699 + css 852,
//     KnowledgeSurface (popover, atlas, player) 3 407 + css 1 077, mark css 464, AdminPage
//     +1 248 (the video panel, admins only)
//   not lazy, ~4.6 kB — KnowledgeBoot in ProtectedSoty 267 + knowledge-read 355, Modal's
//     `knowledgePlace` 147, admin table css 75; dictionaries uk 1 731 + en 1 595, keys 392
// The boot decides whether the lazy guide is fetched, so it cannot be lazy; the dictionaries as
// for 093 above. The same rule the orchestrator approved for 093 on 2026-12-21.
// 2026-12-25, a place has a list of videos, and the guide's words left the site's dictionaries
// (157 keys a language). Measured against the line 072ef87d3, gzip, the orchestrator's decision:
// first screen 4 600 -> 1 800 (dictionaries uk -1 510, en -1 350); lazy 14 400 -> 24 779
// (KnowledgeSurface js and css +7 408, the places' names +1 439, AdminPage +1 521). The lazy figure
// is the measured one, not rounded up: the line itself is 649 B over the total, and that is not
// this feature's to cover.
// The same day, the reward for a watched video (6275b0144), measured in CI against the line
// 4a0e905df, gzip: total 2 032 125 -> 2 037 861, of it lazy 5 630 (the badge, the flight of the
// cells, what was played), in an allowance of its own. The first screen's 106 B take none.
const FEATURE_094_LAZY_ALLOWANCE = 24_779;
const FEATURE_WATCH_BONUS_LAZY_ALLOWANCE = 5_630;
const FEATURE_094_FIRST_SCREEN_ALLOWANCE = 1_800;
// 098 (the header's update button, its window and reminders), 2026-12-23. An owner-approved
// feature; the allowance is the orchestrator's decision of the same day: what CI measured and at
// most 300 B over. Two builds of one job on GitHub's Linux runner, gzip, the line with the catalogs'
// and the recovery's work of the same day, without this branch and with it, measured twice: +13 632 B
// and +13 933 B in all (a build's own hashes move it), all of it lazy — UpdateEngine 7 075 + css 702, fetched only with the `updateButton` flag on; the
// words of the button, the window and the administrator's card in a chunk of their own; AdminPage
// +385; and ReleaseUpdateNotice 3 326 + css 276, the old notices, which left the first screen. The
// first screen itself (the static closure of a space's route) is 2 903 B smaller, 705 756 ->
// 702 853. When the old notices are removed, their weight (3 602 B) is subtracted here. Margin 167 B
// over the worse of the two.
const FEATURE_098_LAZY_ALLOWANCE = 14_100;
// 093 (marketing polish: the open pages, tariffs, install, referral), 2026-12-21. Measured by its
// author, two builds in a row in one tree, gzip (line 41d1d4533 -> b3f43a341, +21 732 B in all;
// the table is fleur/marketing-polish/briefs/BUDGET-093.md):
//   lazy, 12 679 B — fetched by a guest on /, /pricing, /install, by an admin, or on /account:
//     PublicShell.css 2 028, PublicHomePage 1 313, InstallPage 1 036, PricingPage 351, tariff
//     cards ~2 060, AdminPage +2 477, ReferralSection 1 178, WindowsInstallSteps 347, unnamed
//     shared chunks outside the space's closure ~1 890
//   not lazy, 9 053 B — the static closure of a space's route (entry + ProtectedSoty + TeamSpace
//     + WorkspaceShell, JS and CSS) +4 314: the «I have a code» row, Google hints only in Drive
//     spaces, the install window; dictionaries locale-uk +2 147, locale-en +1 703, keys +889
//     (texts were cut once: four duplicates folded into shared keys; about two thirds of the
//     dictionaries' growth is text only a guest reads)
// The dictionaries cannot be lazy by page in this wave (fleur/space-polish/NEXT.md, «lazy
// dictionaries by page»); the orchestrator approved a first-screen allowance of at most 10 kB for
// the exact number after the cut (2026-12-21). To be cut when the dictionaries are split.
const FEATURE_093_LAZY_ALLOWANCE = 12_800;
const FEATURE_093_FIRST_SCREEN_ALLOWANCE = 9_100;
// «Відкрити як папку» (a space as a folder of a Mac), 2026-12-24. Allowed the same day by the
// coordinator of this work; the 416 B the base had to spare under the ceiling stay to it. MEASURED in CI (run
// 51588445155), this branch against 072ef87d3 of the line it grew from, gzip: +25 476 B in all,
// 2 030 274 -> 2 055 750. Make-up:
//   lazy, 24 155 B:
//     SpaceFolderEntry 2 913, on a Mac only, after the first screen: it asks the server;
//     SpaceFolderLayer 19 981 with css 3 228 and the words of both languages, fetched only where a
//     program serves folders; SignOutGuard 1 209, the same
//   not lazy, 1 321 B: code 1 170 (the lazy seams, the address, the room in the header, the gate of
//     signing out; 387 of it are four icons of the window that ride in the shared `icons` chunk),
//     space-shell.css 99, locale-uk 30, locale-en 22. It was 1 961 in the same run before
//     `vite.config.ts` kept four shared modules from becoming chunks of their own.
// tests/space-folder-db/web-size.mjs prints this table in every run of the job.
const FEATURE_SPACE_FOLDER_LAZY_ALLOWANCE = 24_300;
const FEATURE_SPACE_FOLDER_FIRST_SCREEN_ALLOWANCE = 1_370;

// 099 «payments in the product» (2026-12-23), behind a switch on the server that is off. Two builds
// of one job on GitHub's Linux runner, gzip, the line 4a45eb2c1 without this branch and with it:
// 1 886 311 -> 1 909 215, +22 904 B in all.
//   lazy, 18 346 B: BillingPage 6 557 and the plan chooser 3 827 + css 1 378, fetched at /billing and,
//     while paying is open, on the public price page; the parsers of the server's replies 2 050;
//     dictionaries locale-uk +1 148, locale-en +940, keys +592; the public pages +1 299; the helpers'
//     seats in the invitation window +554
//   not lazy, 4 558 B (the static closure of a space's route, 721 478 -> 726 036): the «I have a code»
//     row in a chunk of its own 1 133, the price list and its arithmetic 1 126, the address of a
//     payment screen 781, the switch itself 619, the rest is chunks cut anew. The parsers left the first
//     screen (it was +5 909 with them).
// Measured again after three reviews (2026-12-24, the line 8acde6c73 -> a273b8cd4): lazy 19 199 B,
// first screen 4 696 B. The orchestrator took both as the new allowances.
const FEATURE_099_LAZY_ALLOWANCE = 19_200;
const FEATURE_099_FIRST_SCREEN_ALLOWANCE = 4_700;
// «Landings in the Studio», 2026-12-24: weighed with 099 as one line, two release builds of one job on
// GitHub's Linux runner, gzip: 964201df6 -> 23f1c5b35, total 2 004 366 -> 2 030 415 B. Payments fit
// what they were allowed; the landings' own 2.8 KB, fetched with the Studio and the editor, had no
// allowance and is 2 090 B over the total and 1 858 B over the shared code. The orchestrator allowed
// it on 2026-12-24 for the lazy part only: what is over and up to 384 B for a build's own spread.
// The first screen got no new room: 734 174 B, inside what it had.
const FEATURE_STUDIO_LANDINGS_LAZY_ALLOWANCE = 2_470;
// small-fixes-24, 2026-12-24: menus, tips, dialogs and toasts seen on the full screen, a picture held
// over a tool, and the picture on a landing's card in the Studio (232 B of it). No new dependency.
// MEASURED in CI, gzip, both trees in one job: 2b903ea30 -> 71eff78ac, +944 B; over the ratchets by
// 384 B of shared code and 620 B of the total. The orchestrator (t10k) allowed 850 B on 2026-12-24:
// the 620 that are over and 230 for a build's own spread.
// The same day, defects 5 and 6: the landing viewer's stage holds the page on it until the next one
// can be painted, crossfades, and the grid keeps its place. All of it is in the viewer's own lazy
// chunk (LandingPreviewPage: +674 B of script, +97 B of styles), none in the first screen. MEASURED
// in CI at 261a250fc: over the ratchets by 354 B of shared code and 618 B of the total. t10k allowed
// 850 B more: the 618 and 232 for the spread.
const FEATURE_SMALL_FIXES_24_ALLOWANCE = 850 + 850;
// Money out of the referral program and the payments in the «Change plan» window, 2026-12-25. Two
// release builds of one job on GitHub's Linux runner, gzip, the line a52a66153 without this branch and
// with it (ed3b31bf9): total 2 023 386 -> 2 048 232, +24 846 B, all of it lazy: the partner's page, the
// administrator's referrals and payments, the code at /billing, and the words. The first screen did not
// grow: 734 160 -> 734 059. What is over the tightest of the four sums (the total) is 17 437 B, and up
// to 384 B more for a build's own spread.
const FEATURE_REFERRAL_CASH_LAZY_ALLOWANCE = 17_820;
// The batch of 2026-12-25 for the beta (integration/beta-2512): the space's folder and the fixes found
// while the demo was filmed carry the growth, the inserts add none. Measured on the merged tree against
// the line a52a66153, gzip: the total is over its ratchet by 7 248 B and the shared code by 7 236 B, the
// other two sums by less. t10k allowed one named allowance, for this measure and a build's own spread
// (384 B, as above). It is counted in these four sums alone: the first screen and the Launch graph keep
// their limits, and the Launch graph was brought back under its own by dropping code.
const FEATURE_BETA_2512_LAZY_ALLOWANCE = 7_248 + 384;
// The second batch of 2026-12-25 (integration/beta-2512-2): the hive home, the atlas and its reward, the
// team's pool, the support bot and three branches of fixes. Each branch keeps its own allowance; merged
// (6ba7464c8, CI, gzip), the four sums are still over: 053 by 10 148 B, the total by 10 130 B, growth by
// 8 474 B, existing by 8 320 B. Why: 7 195 B of the line's own room were counted twice, by the pool
// (it grew by 29 903 B and asked for 22 708) and by the first batch, which had used them. The rest is the
// 649 B the line was over when the hive home was weighed, the reward's 106 B on the first screen, which
// took no allowance, 56 B of fix/beta-oddities as measured, and the fixes and new words of the small
// branches. The same web code built at another commit (0f2eade86) is over by 10 542 B in the 053 sum:
// the build carries its commit, and that alone moved the figure by 394 B. So t10k set the allowance at
// 11 150 B, for lazy code: the first screen and the Launch graph keep their limits.
const FEATURE_BETA_2512_2_LAZY_ALLOWANCE = 11_150;
// The third batch of 2026-12-25 (integration/beta-2512-3): the Studio's shadow subtitles, and the fixes
// that followed the second batch, which took 255 B away. Measured in CI on the merged tree 202416026
// (two builds, the same figure), gzip: the total is over by 6 379 B, 053 by 6 371 B, growth by 4 697 B.
// All of it is the Studio's lazy code. Of the 336 B the subtitles had put on the first screen, their
// styles went to the Studio's own sheet; 129 B stay, within its limit. t10k allowed the measure and
// 640 B for a build's own spread (about 400 B), and no more than 7 000 B: the spread is left 621 B.
const FEATURE_BETA_2512_3_LAZY_ALLOWANCE = 7_000;
// The fourth batch of 2026-12-25 (integration/beta-2512-4): videos dropped from the computer onto the
// Studio, pictures and videos replaced in the landing editor, the local app in the language of Soty, the
// ninth package of the space's folder, media laid out by hand in the landing editor, and the fixes that
// followed the third batch. Measured in CI on the merged tree da7f17dd4 (two builds, the same figure),
// gzip, before any allowance: the total is over by 9 090 B, 053 by 9 049 B. Five branches took 8 366 B
// of the total (b10a8b4cd). The landing editor itself is not in the weighed build
// (VITE_LANDING_EDITOR): of its media only the words weigh here. It is lazy code: the first screen had
// grown by 736 B, three blocks of the Studio's styles went to the Studio's own sheets, and it is within
// 30 B of what it was. t10k allowed the measure and 610 B for a build's own spread (about 400 B).
const FEATURE_BETA_2512_4_LAZY_ALLOWANCE = 9_700;
// The blur of inserts in the Studio (feat/studio-blur, the last branch of the fourth batch), 2026-12-26.
// Measured in CI on 909f5fe50, the tree the batch was fast-forwarded to (run 51966205962, two builds, the
// same figure), gzip: the total 2 175 543 B is over by 9 110 B, shared by 7 310 B, 053 by 9 138 B, growth
// from the 045 base by 7 464 B. 9 795 B of the total are the blur: its slider and marks, the drawing, and
// about 5 kB that read the words of the wish. Those come with the inserts and not in a file of their own:
// were that file not to load, what a person hid would be shown. It is lazy code, its styles are in the
// Studio's own sheet; the first screen grew by 69 B (icons), within its limit, which is not raised.
// t10k allowed 9 600 B for the total, and for each other sum the measure and 610 B for a build's own
// spread (about 400 B). One number for all four would loosen the shared sum by 1 800 B for nothing.
const FEATURE_STUDIO_BLUR_TOTAL_ALLOWANCE = 9_600;
const FEATURE_STUDIO_BLUR_SHARED_ALLOWANCE = 7_920;
const FEATURE_STUDIO_BLUR_053_ALLOWANCE = 9_748;
const FEATURE_STUDIO_BLUR_045_GROWTH_ALLOWANCE = 8_074;
// Captions that keep their white words when inserts are replaced (fix/reinsert-white-words), 2026-12-27:
// the question before the paid step when the captions are not sure to stay, the places in doubt, and a
// search of an older version that is asked for again. All of it is words and lazy code; the first
// screen is within its limit, which is not raised.
// MEASURED in CI, gzip, with the branches of 1.8.7 together (3f19390ab, run 52164765792), on Linux,
// the heavier build: the total 2 253 001 B is over by 1 070 B; shared, 053 and growth from the 045
// base by 862 B each. On Windows the total is over by 978 B (run 52164713316). t10k allowed the
// measure and 384 B for a build's own spread, no more than 1 454 B. This replaces the branch's own
// 550 B, which was measured without its neighbours; it is not added to it.
const FEATURE_REINSERT_CAPTIONS_TOTAL_ALLOWANCE = 1_070 + 384;
const FEATURE_REINSERT_CAPTIONS_SHARED_ALLOWANCE = 862 + 384;
// The release's own commit, 1.8.7 (0fec06483), 2026-12-28. It adds no code: the version alone gives the
// files new names, and 162 of 291 change by a few bytes (+11 B at most), +183 B in all. The styles for
// a phone of 390 and 320 before it (fe0a689c7) had left 145 B of room. The first screen is within its
// limit, which is not raised.
// MEASURED in CI, gzip: on Linux the total 2 253 423 B is over by 38 B; shared, 053 and growth from the
// 045 base by 16 B each (run 52180672493). On Windows the total, 2 253 343 B,
// is 42 B within the limit (run 52181234296).
// t10k allowed the heavier build's measure and 384 B for a build's own spread, 550 B at most.
const RELEASE_187_TOTAL_ALLOWANCE = 38 + 384;
const RELEASE_187_SHARED_ALLOWANCE = 16 + 384;
// Holiday themes (seasonal decorations, switchable), 2026-12-21, measured by their author on the
// line (8b3dd626e -> 7808e6035), gzip:
//   lazy, fetched only when the theme is on and the date is inside its window:
//     HolidayLayer 587 + holiday-winter.css 2 008 = 2 595 B (the hat and the snow, SVG masks inline)
//   not lazy, about 0.85 kB:
//     ProtectedSoty ~370 (the calendar check and the lazy wrapper; moved out of the entry chunk,
//     which stays at 7 760), index.css +152 (theme tokens), AccountPage and dictionaries ~300
//     (the switch and its two words)
// The check cannot be lazy: it decides whether the lazy layer is fetched at all. Approved by the
// orchestrator on 2026-12-21 ("a small allowance for what is left once it is out of the entry").
// Second round the same day (812276a1a, asked by the owner through the orchestrator): caps of
// three shapes, icicles and a garland on the space header, holly on the banner (removed 2026-12-23), snow in two
// layers. All of it is in the lazy stylesheet: holiday-winter.css 2 008 -> 4 053 B, so the lazy
// part is 587 + 4 053 = 4 640 B (was 2 595). Not lazy: only the new --holiday-* tokens, which
// must live in tokens.css — index.css 14 338 -> 14 566 B, +228 B. The entry chunk is unchanged.
const FEATURE_HOLIDAY_LAZY_ALLOWANCE = 4_800;
const FEATURE_HOLIDAY_FIRST_SCREEN_ALLOWANCE = 1_150;
// ui-stability (the owner's thirteen notes on jumps and flicker), 2026-12-23. MEASURED in CI, two
// builds side by side, gzip: line 83f598bef against 82903cf15, which holds it, shared/existing
// 1 740 130 -> 1 742 851 = +2 721 B. Make-up:
//   first screen, +1 601 B: the dissolve of a language or holiday change and the rules of what may
//     be copied (`repaint`, `auto-crossfade`) with the files they left (+900), the quick launch
//     over a task in the shell and the picker's compact rows (+363), the raised layer of a window
//     opened from a window and the tick of a select (+215), index.css (+186), the rest -63
//   not on the first screen, +1 120 B: not attributed file by file; the windows changed there are
//     «Replace inserts» with its pair of players and the task editor
// Cut before asking, from +83 946: the quick launch goes through LaunchSpace, so launch code has
// one way in again and stays in the launch graph; who opens it is a module apart; the small files
// this work had split off are back in `app-entry` and `space-small`. Allowed by the orchestrator on
// 2026-12-23: the measured number and at most 300 B. To be cut at the next re-baseline.
const FEATURE_UI_STABILITY_SHARED_ALLOWANCE = 3_000;
// link-drops (a dropped link between the page, Soty and the server no longer fails live work in
// the queues, the tools and the export), 2026-12-23. MEASURED in CI, two builds side by side, gzip:
// line 473dbccc6 against the merge bb76ec480, shared/existing 1 744 979 -> 1 749 676 = +4 697 B
// (+4 689 B on the line before it). Make-up:
//   first screen, +3 511 B: space-small +3 039 (`over-link`, `link-loss`, `agent-run`,
//     `queueFailure` and the space's queues that wait a drop out), App +224, the entry +187
//   not on the first screen, +1 186 B: the tools' pages, the inserts and the export; not
//     attributed file by file
// Cut before asking, from +5 980: the four small modules went into `space-small`, which also ended
// two import circles between chunks. The rest is the recovery itself: the queues live on the first
// screen, so what keeps them alive does too. Allowed by the orchestrator on 2026-12-23: the
// measured number and 303 B for a build's own spread. The line's own 274 B over the 053 base at
// 473dbccc6 are not covered here. To be cut at the next re-baseline.
//
// The second part, the same day. MEASURED in CI, two builds side by side, gzip: line 7261a0450
// against the merge 4a8a0fff0, shared/existing 1 760 150 -> 1 762 740 = +2 590 B, of it
// space-small +1 789 and space-reads +305: a file Soty dropped is made once more and exactly once,
// the queue says what it waits for and waits an update of Soty out, a task or a launch whose answer
// was lost is not made twice, and files the computer would not give are named. The texts were cut
// first. Both parts: 4 697 + 2 590 = 7 287 B. Allowed by the orchestrator on 2026-12-23: that and
// 384 B for a build's own spread.
const FEATURE_LINK_DROPS_SHARED_ALLOWANCE = 7_671;
// «Close links» (a file, a folder with all in it, a selection) and public links without metadata,
// 2026-12-24. MEASURED on one Mac, two builds side by side, gzip: base 6e5c05905 against acf68f013,
// all assets 1 887 880 -> 1 894 406 = +6 526 B. Make-up:
//   lazy, fetched by an action: the window with its own words 2 779
//   with a space (the static closure of space-small, 542 751 -> 545 370 = +2 619): the marks of
//     open links 990, the cleaner of files +830 (it was there before; memory and time no longer
//     grow with the samples of a file, a safety fix), `space-share-clean` 246 (which files have no
//     link), the action, its reasons and its request about 550
//   the rest is spread over lazy pages; `link-analytics` 630 became a chunk of its own, 243 of it
//     left AddToTask
//   the site's entry +248
// Allowed by the orchestrator on 2026-12-24: 6 900. Cut the same day, over the line 6d38d915d, to
// what is over the limit without it, 6 208 B, and 392 B for a build's own spread. To be cut at the
// next re-baseline.
// Measured again on the merge with space-delete and catalogs-tail (8df208ff2): total 2 000 466 B,
// 38 B over the ratchet. Raised by 100: space-delete's own allowance grew by 247 beneath it.
const FEATURE_LINKS_CLOSE_SHARED_ALLOWANCE = 6_700;
// 097, the landing editor, which only a build with VITE_LANDING_EDITOR=on carries. A build without
// it has no chunk of the editor (about 33 KB, lazy), but every page still downloads its tool entry
// and its words in the dictionaries. Measured in CI, two builds side by side, gzip: line
// dbd553de6 against e3be83a4c, shared/existing 1 748 644 -> 1 751 437 = +2 793 B. Turning the
// editor on in production will need the page's own allowance.
// +400 B on 2026-12-24 for the editor's own scrolling, allowed by the orchestrator (t10k).
const FEATURE_097_LANDING_EDITOR_SHARED_ALLOWANCE = 3_400;
// The side panel beside a list (files first), 2026-12-23: a build switch, on in the beta only.
// MEASURED in CI, two builds side by side, gzip, without the switch: 373db0935 against 8aedc82d5,
// shared/existing 1 751 135 -> 1 752 033 = +898 B: what the explorer's one pane and the splitter's
// double click cost where the panel itself is not carried. Cut before asking, from +2 451: the
// sheet, the width and the room hooks and three strings leave a build without the panel. The
// orchestrator allowed up to 2 500 on 2026-12-23; this takes the measured number and 302 B for a
// build's own spread. Turning the panel on in production will need its own number.
// The same day launches, tasks and the quiet space ground joined it. MEASURED in CI the same way:
// c5ac1d2fb on line 8e46b19de read 686 398 B over the 053 base against 686 305 B allowed = +93 B
// past the 1 200, after cuts from +1 056 B: styles and branches of the panel left this build. What
// stays keeps words typed in a task, a note or a launch, which a build without the panel lost too.
// So 1 293 B and the 384 B the orchestrator set for a build's spread, within the same 2 500; the
// total ratchet is not raised.
const FEATURE_SIDE_PANEL_SHARED_ALLOWANCE = 1_677;
// side-panel-important, 2026-12-24: words not yet saved outlive a reload, a teammate's text is never
// written over unasked, two open editors of one note show one text, and a launch that was not read
// or copied can be closed. No new dependency.
// MEASURED in CI, gzip: 2870e3c47 against line 6e825a394, total 1 987 023 -> 1 987 976 = +953 B,
// shared/existing +775 B, first screen -13 B; 293 B over the 053 ratchet for shared code and 586 B
// over the total. The orchestrator (t10k) allowed up to 350 B and 800 B on 2026-12-24, a build's
// own spread included: 350 B here and 750 B in the total. To be cut at the next re-baseline.
const FEATURE_SIDE_PANEL_WORDS_SHARED_ALLOWANCE = 350;
const FEATURE_SIDE_PANEL_WORDS_TOTAL_ALLOWANCE = 400;
// inserts-undo, 2026-12-24: «Back as it was» for replaced inserts, «Cancel» for a swapped video, a
// price before every paid press, and a stop that is a stop. No new dependency.
// MEASURED in CI, gzip: 20e911ddc against line 5da160189, two builds side by side, total
// 1 987 870 -> 1 991 058 = +3 188 B, first screen +82 B. The tightest of the four sums, shared code
// over the 053 base, is over by 3 045 B; this is that and the 384 B of a build's own spread. The
// orchestrator (t10k) allowed 3 450 B on 2026-12-24.
// MEASURED again with the line in it, after the button's reason and its steady place: 92c54cbf0
// against line 9739f14ca, total 1 992 060 -> 1 995 774 = +3 714 B, first screen +131 B; only the
// total was over, by 49 B. t10k allowed that and up to 150 B for a build's own spread: 3 650 B. To
// be cut at the next re-baseline.
const FEATURE_INSERTS_UNDO_SHARED_ALLOWANCE = 3_650;
// The free tools as one bench (tabs, one batch bar, files dropped anywhere on the window, the 2FA
// line on the home page), 2026-12-23. MEASURED in CI, two builds side by side, gzip: line 9d3b81583
// against 2397ec419, which holds that line and stage A of the side panel. The tightest of the four
// sums, over the 053 base: 685 752 B against 672 045 B = 13 707 B over. The same web code built
// again (9f542dcc8, only tests differ) read 13 874 B: the commit's SHA is in 223 files, so a build
// is not repeatable to the byte. The number here is the larger reading and 384 B for that spread.
//   shared/existing 1 751 220 -> 1 767 617 = +16 397 B, stage A of the side panel included
//   first screen 709 214 -> 722 955 = +13 741 B: ProtectedSoty +3 914 (the 2FA line and the deck of
//     tabs), PageDrop +3 719 and its sheet +2 293, tool-bench +3 450, two-factor-code +2 558,
//     first-leaves +1 407, space-small +1 247; index.css gives back 5 146
//   not on the first screen: the reader of a QR picture, 4.6 kB, lazy
// Cut before asking, from 14 828 over: the styles and words of the old file cards, small chunks
// joined. Allowed by the orchestrator on 2026-12-23. To be cut at the next re-baseline.
const FEATURE_FREE_TOOLS_SHARED_ALLOWANCE = 14_260;
// The start page (the accepted page a guest sees), 2026-12-23. Two builds of one job on GitHub's
// Linux runner, gzip, the line b8f56b69d without this branch and with it: +37 589 B in all.
//   lazy, ~36.9 kB — fetched only when its block comes on screen: SpaceScenes 10 341 + css 4 953,
//     Showcase 8 517 + css 2 947, what the two share 2 662; and the public pages' own files, which
//     a signed-in person does not open: PublicHomePage +5 547 + css 2 737, PricingPage +2 188,
//     PublicFaq -1 866, the shell's css -544; the rest is code moving between shared files
//   first screen, +675 B
// The orchestrator's rule for this page: the worst measure plus 384 B, and never over 38 400.
// With the review's fixes, the product's words and two more buttons the same job measured +37 989 B
// (bac877f7b against line 4a8a0fff0, first screen +736 B). The number was not raised with it: the
// 16 B over are held by the line's own room under the ceiling.
// The hive home page takes that page's place, 2026-12-25. Two local builds on one Mac, gzip: the
// line (072ef87d3) 2 031 444 B, this branch 2 049 959 B. So the page costs 18 515 B, with the old
// start page, its scenes and their sheets already deleted.
//   lazy 28 890 -> 43 842: the wall 22 156 + css 463, the tools' shows 4 229, the space's 3 558,
//     what the two share 7 673 + css 5 763; the page itself 5 707 + css 2 343
//   the entry chunk 7 052 -> 7 076: no new code, one more import line (the bundler gave
//     recoverable-lazy a chunk of its own); index.css +792, the page's tokens
// Added: 18 515, and 150 for a build's own spread. The orchestrator (t10k) allowed up to 20 000 on
// 2026-12-25. The 649 B the line itself is over this ceiling in the same local build are the
// line's own debt and are not covered here.
const FEATURE_START_PAGE_SHARED_ALLOWANCE = 37_973;
const FEATURE_HIVE_HOME_SHARED_ALLOWANCE = 18_515 + 150;
// "What's new" (whats-new/): eight live scenes after an update, off until a build turns them on.
// Measured in Linux CI, two builds on each side. Six scenes on the line with the start page (run
// 51458418780): shared +27,980, of it 462 B on the first screen. The two of the landing editor and the
// side panel, and the schedule's in place of a task's (run of 2026-12-27, f62e9fbe against e99a4263):
// shared 2,046,230 -> 2,054,699 = +8,469, of it 54 B on the first screen.
// The first screen pays for the lazy seam, the menu's row, the press that waits and the watcher's
// "does the page hold work"; the rest comes only when the news open, a scene at a time, none over 5 KB.
// 384 B over the measure is the room for a compiler's or a neighbour's shift.
const FEATURE_WHATS_NEW_FIRST_SCREEN_ALLOWANCE = 516 + 384;
const FEATURE_WHATS_NEW_LAZY_ALLOWANCE = 35_933;
// Studio limits (a long video is exported, one variation more is not a new montage), 2026-12-24.
// MEASURED in CI (run 51470196545), five builds on each side, gzip: the candidate 596210500 without
// this branch and with it, shared/existing 1 839 082 -> 1 842 705 = +3 623 B, launches unchanged.
// Nearly all of it is lazy, in the studio; the frame's move (frame-move.ts) was then taken off the
// first screen. Allowed by the orchestrator (t10k) on 2026-12-24: the measure and up to 384 B for
// a build's own spread, 5 000 at most, 300 B of it on the first screen.
const FEATURE_STUDIO_LIMITS_SHARED_ALLOWANCE = 4_000;
// The header's right side as one pill that flows between its states (StatusPill, pill-morph).
// MEASURED in CI, two builds side by side, gzip: d047a089b against line 4a45eb2c1, total
// 1 886 311 -> 1 887 627 = +1 316 B, shared/existing 1 768 615 -> 1 769 976 = +1 361 B. Cut before
// asking: the update's code no longer pulls the pill's shell with it, and the space's mid-size
// chunk stays off the screen before sign-in. The orchestrator allowed 1 700 B on 2026-12-23, the
// measured total and 384 B for a build's own spread.
const FEATURE_HEADER_STATUS_SHARED_ALLOWANCE = 1_700;
// launches-fix, 2026-12-24: edits made by hand are shown and carried over an update of the Launch, a
// restore says what it will change, creatives outlive the window they were dropped into and are
// written once the server answers, and the end of a re-stitched video is the one that was chosen.
// MEASURED in CI, gzip: 345c0e7a9 against line 596210500, the exclusive Launch graph
// 99 464 -> 103 596 = +4 132 B, shared/existing 1 839 119 -> 1 840 294 = +1 175 B (its words, the
// API it calls, the toast that stays), total 1 956 835 -> 1 962 142 = +5 307 B. Allowed by the
// orchestrator on 2026-12-24: what is measured and up to 384 B for a build's own spread, no more
// than 4 200 B in the Launch graph and 1 700 B outside it. To be cut at the next re-baseline.
// Its second part (both people's notes stay) MEASURED in CI, gzip, on the side panel's 5da160189: two
// builds of 9ba603a53 gave shared/existing 1 861 206 and 1 861 259 B against 1 861 240 B, total
// 1 988 093 and 1 988 161 B against 1 988 140 B, 19 and 21 B over. The orchestrator (t10k) allowed on
// 2026-12-24 what is over and up to 150 B for a build's own spread: 165 B, in both sums at once.
const FEATURE_LAUNCHES_FIX_LAUNCH_ALLOWANCE = 4_200;
const FEATURE_LAUNCHES_FIX_SHARED_ALLOWANCE = 1_550 + 165;
// The space's pictures screen and its upload window (images-ui): the shared drop zone, the chosen
// pictures shown before they are sent, progress and a partial result, and a chosen set that waits
// while the window is closed. No new dependency.
// MEASURED in CI, gzip: 6faca0565 against line 0a8a53e04, total 1 890 546 -> 1 894 698 = +4 152 B;
// first screen +284 B (PageDrop, icons), the rest in the lazy pictures window. The orchestrator
// allowed 4 300 B on 2026-12-24, the measured total and a build's own spread.
const FEATURE_IMAGES_UI = 4_300;
// One delete window for every way a catalog can be deleted: it names the catalogs that go along,
// and the trash keeps them for seven days. No new dependency.
// MEASURED in CI, two builds side by side, gzip. The feature: b3329d7a1 against line ce523af87,
// total 1 964 526 -> 1 969 690 = +5 164 B, first screen +2 162 B. Then the window, the names, the
// trash's styles and the storage list became lazy: aa79f4973 against line 01e688d9e, first screen
// 732 315 -> 730 982 = -1 333 B, total 1 984 627 -> 1 987 136 = +2 509 B (small files compress
// worse). 4 946 B of the two is over the ratchet; this is that and a build's own spread. The
// orchestrator (t10k) allowed up to 5 450 B on 2026-12-24: the first screen before the sum. To be
// cut at the next re-baseline.
const FEATURE_CATALOG_TRASH_SHARED_ALLOWANCE = 5_200;
// catalogs-bulk, 2026-12-24: the quick launch's table and a bulk change of the catalogs outlive a
// closed window, a reload, a lost answer and a space that was not paid for. No new dependency.
// MEASURED in CI, gzip: 47773445d against f2554847e, total 1 974 865 -> 1 984 577 = +9 712 B, the
// exclusive Launch graph 104 185 -> 108 005 = +3 820 B, the rest +5 892 B: nearly all of it lazy,
// in the catalogs window; first screen +255 B. Allowed by the orchestrator (t10k) on 2026-12-24:
// the measure and up to 384 B for a build's own spread, 10 100 B at most.
const FEATURE_CATALOGS_BULK_LAUNCH_ALLOWANCE = 4_000;
const FEATURE_CATALOGS_BULK_SHARED_ALLOWANCE = 6_090;
// small-gaps, 2026-12-24: invitations on the paused screen, typed input kept through a change of
// rights, one state per catalog row, the news at once or not at all. No new dependency.
// MEASURED in CI, gzip: 14ca89d77 against 01e688d9e, total 1 984 627 -> 1 986 402 = +1 775 B,
// first screen +404 B. Measured again after the merge with the line (79819f13c against 6d38d915d):
// total 1 988 194 -> 1 989 847 = +1 653 B, shared +1 621 B, first screen +451 B; the line had 111 B
// left, so this needs 1 542 B and a build's own spread of up to 384 B (the orchestrator's rule).
const FEATURE_SMALL_GAPS = 1_900;
// catalogs-tail, 2026-12-24: a canceled quick table remembers the rows already sent, an unkept
// draft is said, and what waits for payment goes on by itself. No new dependency.
// MEASURED in CI, gzip: 7609eaad1 against small-gaps (4b14f2ede): exclusive Launch graph
// 108 310 -> 110 229 = +1 919 B, shared +462 B, total +2 381 B. Against the ratchets: the Launch
// graph is 1 599 B over at the tighter of its two, the total 1 873 B; margins within the
// orchestrator's rule (150 B, 384 B where shared code is).
const FEATURE_CATALOGS_TAIL_LAUNCH_ALLOWANCE = 1_740;
const FEATURE_CATALOGS_TAIL_SHARED_ALLOWANCE = 330;
// space-delete, 2026-12-24: the spaces deleted within the last seven days and "bring back" under the
// lobby, the showcase and the wizard; a space that came back with no plan says so. No new dependency.
// MEASURED in CI, gzip: de74ef500 against 6d38d915d, total 1 988 194 -> 1 989 694 = +1 500 B, first
// screen +1 258 B; over the ratchets by 1 403 B of shared code and 1 389 B of the total. The
// orchestrator (t10k) allowed up to 1 850 B on 2026-12-24: here what is over and 150 B for a build's
// own spread. The window fetched on demand was weighed too: -184 B on the first screen, +1 486 B in all.
// Merged after catalogs-tail: total 1 993 891 B on 5ce5c26ef, 63 B over, where the same web read
// 1 993 813 on 689538a4b: a build's own spread. Raised to 1 800, under the 1 850 allowed.
const FEATURE_SPACE_DELETE = 1_800;
// team-pool, 2026-12-25: a team's pool of gigabytes and places, a person's share of it, asking for
// more, and a refusal for room in the pool's words wherever one is shown. No new dependency.
// MEASURED in CI (run 51772170690), two builds side by side, gzip: the pool against the line
// a52a66153, total 2 023 600 -> 2 053 503 = +29 903 B, shared/existing 1 894 708 -> 1 924 507 =
// +29 799 B, the exclusive Launch graph 110 286 -> 110 397 = +111 B. Cut first: what the space's
// screens want of the pool is one chunk on demand (team/pool/pieces.ts), so the space's first
// screen pays 936 973 -> 940 678 = +3 705 B of it; it was +15 033 B, and the Launch graph +322 B.
// Over the ratchets: the total by 22 708 B, the Launch graph by 27 B at the tighter of its two.
// Here is what is over and the neighbours' room for a build's own spread, 384 B and 150 B; the
// Launch part counts in the total too, so the shared one is less by it.
const FEATURE_TEAM_POOL_LAUNCH_ALLOWANCE = 27 + 150;
const FEATURE_TEAM_POOL_SHARED_ALLOWANCE = 22_708 + 384 - FEATURE_TEAM_POOL_LAUNCH_ALLOWANCE;
// release-flags, 2026-12-27: the owner's word to give people what the release carried hidden: the
// side panel, the landing editor, the atlas and the rest of apps/web/build-switches.ts. Written in
// their own branches while the release's build dropped them; most of the weight is the landing
// editor's page, 41 211 B, fetched when it is opened. No new dependency.
// MEASURED in CI (run 52135819490), two builds side by side, gzip: cae05996c against the line
// e99a42638, total 2 174 621 -> 2 235 398 = +60 777 B, shared/existing 2 046 230 -> 2 106 886 =
// +60 656 B, the exclusive Launch graph +121 B, the first screen 739 905 -> 742 618 = +2 713 B: the
// rest is fetched when the thing is opened. Over the ratchets: the total by 59 365 B, the shared code
// by 59 161 B.
// The fixes after it (the search's result in the panel, the assistant's button, the search box on a
// phone) are +114 B and a rule of CSS. The same code is some 380 B heavier built on Windows, so the
// allowance is by that build: 68327065a there is 2 235 895 (run 52143432674), over the total's
// ratchet by 59 862 B. Here is that, the rule's 29 B and the neighbours' 384 B for a build's own spread.
const FEATURE_RELEASE_FLAGS_SHARED_ALLOWANCE = 59_862 + 29 + 384;
// The files' side panel (feat/files-side-panel, ed5b19f4e), 2026-12-27: every act on a chosen file,
// its transcript and its player in one panel, in place of the row over the list. No new dependency.
// MEASURED in CI, gzip, the four branches of 1.8.7 together (40bf11519): on Windows, the heavier
// build, the total is 2 251 547 against the ratchet's 2 244 777 = 6 770 B over (run 52154857845), on
// Linux 6 533 B over (run 52154863116). The first screen, +1 246 B, stays under its own ceiling.
// Allowed by the orchestrator (t10k) on 2026-12-27: the measure and 384 B for a build's own spread,
// 7 154 at most.
const FEATURE_FILES_PANE_SHARED_ALLOWANCE = 6_770 + 384;
// storage-visible, 2026-12-28: how much of an R2 space's storage is used, in its header for everybody
// in it (owner's word). Part of the first screen, since it is always there. No new dependency.
// MEASURED in CI (run 52324768508), gzip, 8fd93d9d0 against 4f9a0b5f2: total 2 253 111 -> 2 254 518 =
// +1 407 B, the first screen's code +594 B and its styles +290 B, under their own ceilings. Over the
// ratchet of shared code by 723 B on Windows, the heavier build, and by 713 B on Linux. Allowed by the
// orchestrator (t10k) the same day, 1 252 B at most: here the measure and 384 for a build's own spread.
const FEATURE_STORAGE_VISIBLE_SHARED_ALLOWANCE = 723 + 384;
// 100 and 101, 2026-12-29: the inserts of a team with the content manager, and the «Team» plan over
// several spaces with its shares and its trial. One allowance, since the two are one branch. No new
// dependency. MEASURED in CI, gzip, d6c74460a against a6a6cd35c (runs 52614246559, 52615406665): total
// 2 254 333 -> 2 282 189 = +27 856 B, of it +19 053 B fetched when opened and +8 803 B on the first
// screen, under its own ceiling: the signs on the given folders, the members' duty, the notices. The
// run of the inserts was taken out of it. Over the ratchet of shared code by 27 312 B, of the total by
// 27 275 B. Allowed by the orchestrator (t10k) the same day: the measure and 384 for a build's own spread.
const FEATURE_100_101_SHARED_ALLOWANCE = 27_312 + 384;
// beta-189, 2026-12-30: the 25 corrections of the walk over 100 and 101 on the beta (the words of the
// team's cards, the plan a space had, the section outside a role, the reason of a waiting catalog).
// No new dependency. MEASURED in CI, gzip, 5e9bf61dc against 8ed3e694a (run 52655999621): total
// 2 282 090 -> 2 286 395 = +4 305 B on Windows, the heavier build, +4 297 B on Linux. Over the ratchet
// of the total by 3 785 B, of shared code by 3 608 B. Allowed by the orchestrator (t10k) the same day:
// the measure exactly.
const FEATURE_BETA_189_SHARED_ALLOWANCE = 3_785;
// studio-189, 2026-12-30: five changes of the Studio from the owner's walk over the beta. The shares a
// wish asks for, the signs on inserts not about the words and «other clips» (+10 083 B by the branch's
// own measure); the rest, about 8.8 KB, is the trim of an uploaded video, the rhythm of the inserts,
// «after / before / side by side», and many projects chosen at once. The Launch graph grew with the
// last: its list takes the same choosing. No new dependency.
// MEASURED in CI (run 52773938597), gzip, 3283862f4 against af65cf2de: total 2 285 911 -> 2 304 778 =
// +18 867 B on Windows, +18 863 B on Linux; shared/existing 2 132 451 -> 2 150 176 = +17 725 B, the
// exclusive Launch graph 110 461 -> 111 619 = +1 158 B. Allowed by the orchestrator (t10k) the same day:
// the growth exactly, with no room added for a build's own spread.
const FEATURE_STUDIO_189_SHARED_ALLOWANCE = 17_725;
const FEATURE_STUDIO_189_LAUNCH_ALLOWANCE = 1_158;
// studio-189, the second laying on the beta, 2026-12-30: the Studio's panel made anew, «Export» with the
// re-stitch in it, the team's pictures and videos of a re-stitch at their levels, the order of the
// Studio's projects, the budget in the side panel of a launch, and what the walk over the beta found.
// The Studio's library of media is asked for only where the levels are drawn, so the space opens
// without it. No new dependency.
// MEASURED in CI (run 52821840297), gzip, 11ed8d3a5 against bfbc0ecf0: total 2 304 424 -> 2 328 123 =
// +23 699 B on Windows, +23 690 B on Linux; shared/existing 2 149 850 -> 2 173 367 = +23 517 B, the
// exclusive Launch graph 111 593 -> 111 774 = +181 B. Allowed by the orchestrator (t10k) the same day:
// the growth exactly, with no room added for a build's own spread.
const FEATURE_STUDIO_189B_SHARED_ALLOWANCE = 23_517;
const FEATURE_STUDIO_189B_LAUNCH_ALLOWANCE = 181;
// Studio 189c, over 189b (93d3d6eee): the audit of memberships (0 B), a project that comes back after it
// was deleted (+473 B), the AI agent section of the account page (+3 952 B) and the guards of a content
// manager (0 B, no web in it). MEASURED in CI (run 52838022114), gzip, on Windows: total
// 2 328 048 -> 2 332 473 = +4 425 B; on Linux +4 424 B; shared/existing 2 197 705 -> 2 202 122 =
// +4 417 B, the exclusive Launch graph 111 773 -> 111 781 = +8 B. Allowed by the orchestrator (t10k):
// the growth exactly, with no room added for a build's own spread.
const FEATURE_STUDIO_189C_SHARED_ALLOWANCE = 4_417;
const FEATURE_STUDIO_189C_LAUNCH_ALLOWANCE = 8;
// An upload that outlives a restart, over the line (1d9acb743): a finished video is kept until it is
// uploaded, and the reads of a space are repeated. MEASURED, gzip: on Linux in CI (run 52863037378) total
// 2 332 570 -> 2 333 461 = +891 B. The web carries the SHA of its commit, so the same code weighs
// differently from commit to commit: 16 builds of it that differ in the SHA alone gave 2 333 155 to
// 2 333 752 B, counted by the official Node (the build of the CI commit gave the CI number to the byte).
// The heaviest is 351 B over the ratchet of 2 333 401. Allowed by the orchestrator (t10k): what was
// measured, with no room added.
const FEATURE_UPLOAD_RESTART_SHARED_ALLOWANCE = 351;
// Package 190 over the line (d03138700): the trash that follows the server, an empty picture pool said as
// such, whole names in the creative picker. MEASURED in CI (run 52905937237), gzip, on Linux. Means of the
// same four revisions built on each side: total 2 333 454 -> 2 334 111 = +657 B; alone the trash is +652 B,
// the picker +42 B, the empty pool +14 B (+101 B in the exclusive Launch graph). As above, the SHA of the
// commit moves the weight: 16 builds of the package gave 2 333 899 to 2 334 522 B, and the heaviest is
// 770 B over the ratchet of 2 333 752, 11 B of them in the Launch graph (111 905 over 111 894). What was
// measured, with no room added.
// The walk of the package on the beta (102b7c4b5) then mended the stopped launch and the stopped row of a
// quick launch on a phone. MEASURED the same way (run 52983745964): 16 builds gave a Launch graph of
// 111 905 to 111 966 B, the heaviest 61 B over. Allowed by the orchestrator (t10k): 11 + 61, no room added.
const PACKAGE_190_SHARED_ALLOWANCE = 759;
const PACKAGE_190_LAUNCH_ALLOWANCE = 72;
// The people of a «Team» plan over the line (d81815c7a), 2027-01-01: the lead's list of people with its
// forms, the page of an invitation at /join, and the words of both. MEASURED in CI (run 53067415617), gzip,
// on Linux: 16 builds that differ in the SHA alone gave 2 340 012 to 2 340 611 B against 2 334 029 to
// 2 334 610 B of the line built the same way (run 52983745964), mean +6 028 B. Both screens load when they
// are opened: of it 616 B are in the JavaScript of the first screen, its CSS did not change. The heaviest
// build is 6 028 B over the ratchet of 2 334 583, 10 B of them in the Launch graph (111 976 over 111 966).
// Allowed by the orchestrator (t10k) on 2027-01-01: what was measured, with no room added.
// The same day, after the review (f7802003f, run 53077906936): what the screens say of a space that closes off
// the team, a seat bought with the same press as the link, and the most members a plan lets in. 16 builds gave
// 2 340 506 to 2 341 131 B, the heaviest 520 B over. Allowed by t10k: 6 018 + 520, no room added.
// Then 826a7518b, which leaves the Launch graph alone, read 111 977 B in CI (run 53086147124): 1 B over the
// 10 B allowed. The SHA built into the web moves the hashes, and with them the gzip, by tens of bytes: the 64
// builds before it spread over 71 B (111 905 to 111 976). «Exactly what was measured» is therefore a fall by
// chance on some next SHA, so t10k allowed room on purpose: 64 B here, and 64 B over the heaviest total of
// 2 341 131 B (2 334 583 + 6 548 + 64 = 2 341 195).
const FEATURE_TEAM_PEOPLE_SHARED_ALLOWANCE = 6_548;
const FEATURE_TEAM_PEOPLE_LAUNCH_ALLOWANCE = 64;
// The way out of a closed space over the line (86d73b08a), 2027-01-01: its owner sees the files, downloads and
// deletes them, and deletes the space. MEASURED in CI (run 53094311477, 1005ff59f), gzip, on Linux: 16 builds
// that differ in the SHA alone gave 2 344 533 to 2 345 100 B, the heaviest 3 905 B over the ratchet of
// 2 341 195; the exclusive Launch graph stays within its own. The screen is a chunk of its own, loaded only
// where a space is closed. Allowed by the orchestrator (t10k): 3 905, and 64 B of room, because the SHA built
// into the web moves the gzip by tens of bytes.
// The same day, after the review (d993bad1a, run 53100406773): a big folder deleted in portions with the count
// on screen, the files promised only where the server gives them, and a text of its own for a space closed on
// purpose. 16 builds gave 2 344 805 to 2 345 311 B, the heaviest 4 116 B over the ratchet of 2 341 195. Allowed
// by t10k within 600 B more: 4 116, and the same 64 B of room.
// The same day, several downloads in a row (0db97585a, run 53107284211): the files that did not come are
// named and taken again, and a large one is handed to the browser only once the last is its own. Both the
// explorer and a closed space use it, so 1.1 kB of the whole feature is in the first screen of a space. 16
// builds gave 2 345 008 to 2 345 896 B, the heaviest 4 701 B over the ratchet of 2 341 195. Allowed by t10k:
// 4 701, and the same 64 B of room.
// The same day, a deletion the database cancelled is asked for again, twice at most, after a pause. Allowed by
// t10k: 64 B more.
// 2027-01-02, the storage of a person by five GB and an ask for inserts that leaves a trace (040fc976e, run
// 53286490327): 16 builds gave 2 345 564 to 2 346 356 B, the heaviest 5 161 B over the ratchet of 2 341 195.
// Allowed by t10k within 512 B more: 5 161, and the same 64 B of room.
const FEATURE_CLOSED_SPACE_EXIT_SHARED_ALLOWANCE = 5_225;
// 2027-01-02, the analysis of a team's inserts waits a pause of the server out and goes on by one press, and a
// folder's tile counts its videos (eae754fe7, run 53290672674): the words in both languages are in the first
// screen. 16 builds gave 2 346 315 to 2 346 960 B, the heaviest 5 765 B over the ratchet of 2 341 195, 540 B over
// the allowance above. Allowed by t10k: 5 765 and 64 B of room, less the 5 225 already given.
const FEATURE_TEAM_POOL_POLISH_SHARED_ALLOWANCE = 604;
// The same day, the flaws the acceptance of "Team" found (b5b5ee745, run 53299010925): an
// invited person is not bought twice, a form keeps what was typed and says why it refused, and the words for it in
// both languages are in the first screen. 16 builds gave 2 347 288 to 2 347 803 B, the heaviest 6 608 B over the
// ratchet of 2 341 195. Allowed by t10k: 6 608 and 64 B of room, less the 5 829 already given.
const FEATURE_TEAM_FIXES_SHARED_ALLOWANCE = 843;
// Owner-approved 1.3.0 route allowances. The root chunk and global download
// ratchets remain unchanged; historical 1.2.10 evidence retains its original cap.
// Owner approved 2026-11-09 for 047+049: +2 000 for Launch reliability (measured 50 447).
// Owner approved 2026-11-10 for 1.4.1: the catalog video fields and publication status
// ship in production instead of a beta-only chunk (measured 52 389).
// Owner approved 2026-11-13 for 1.4.4: published 1.4.3 already measured 54 054 B;
// the new reliability fixes remain bounded at 54 500 B (hosted build: 54 357 B).
const LAUNCH_EXCLUSIVE_CEILING = 54_500;
// 1.8.1 (2026-12-06): quick catalogs, the sheet editor, timer and batch delete (measured +20 868).
const RELEASE_181_LAUNCH_ALLOWANCE = 21_200;
// 1.8.1 (2026-12-06): shared code over the 053 base since the 070 baseline (2026-11-24), which
// this check (it needs a fresh web build) did not see in between: 057 R2 spaces and their
// explorer, 079 universal launches, quick catalogs, the sheet editor, recovery banners. Measured
// 258 933 against 118 700; no new dependency. Recorded, to be cut in a later pass.
const RELEASE_181_SHARED_ALLOWANCE = 141_000;
// 1.4.4 existing growth is already included in the release ceilings below.
// Charge 053 once; retain its exact detached-base incremental checks.
// Owner-requested durable server batches, automatic setup, compact settings and
// canonical rename supersede the browser-local follow-up scope. Measured growth
// is 11,445 B Launch and 9,296 B shared against the same exact release base.
// Allocate at most 12 kB Launch and 10 kB shared for the complete feature; all
// descendants, including the activation-only rename dialog, remain charged.
// Root/entry/largest/Accounts and the original baseline ratchets stay unchanged.
const FEATURE_053_LAUNCH_ALLOWANCE = 12_000;
const FEATURE_053_LAUNCH_INCREMENT_CEILING = 12_000;
const FEATURE_053_SHARED_ALLOWANCE = 10_000;
// Integrated 1.2.10 includes the completed R2 library, quota and schedule UI;
// measured shared growth is 30,145 B against the unchanged clean 045 base.
const FEATURE_045_INCREMENTAL_ALLOWANCE = 32_000;
// Owner approved for 1.3.0: relative growth only, without increasing the global cap.
// Owner approved 2026-11-09 for 047+049 (measured 61 022 integrated): relative growth only.
// Owner approved 2026-11-10 for 1.4.1: catalog video variants and deferred publication
// are in the production bundle, no longer tree-shaken behind a beta flag (measured 65 454).
// Owner approved 2026-11-13: reconcile the shipped 1.4.3 growth (84 012 B) and
// bound the 1.4.4 candidate (84 737 B locally), preserving the clean 045 base.
const RELEASE_130_SHARED_GROWTH_CEILING = 85_500;
// Owner approved 2026-11-09: global ratchet allowance for 047+049 (measured +22 268 B).
// Owner approved 2026-11-10 for 1.4.1: the same features now ship in production
// (measured +26 700 B against the original ratchet plus the 045 allocation).
// Owner approved 2026-11-13: the coupled existing-assets ceiling is 1 083 288 B.
// That allowance (46 500 B) stacked on the 2026-10-09 total; 070 T072's
// recalculation took it in, with 045's, 053's, 1.5.9's and 1.6.2's.
// Owner approved 2026-11-23: raise to what 1.5.9 already ships rather than cut
// shipped features. Measured on release/1.5.9 (87c203c): Launch graph 67 530 B
// (hosted 67 513-67 551 B), shared/existing 1 135 013 B. No dependency was added
// since 1.4.4; the growth is feature code: durable launch batches, the creative
// picker and auto-crossfade, catalog rename/video replacement dialogs, the image
// pool admin, the native app update notice, navigation and their styles.
// Root/entry/largest/Accounts and the historical baselines stay unchanged.
const RELEASE_159_LAUNCH_ALLOWANCE = 1_500;
const RELEASE_159_SHARED_ALLOWANCE = 43_500;
// Same owner rule (2026-11-23), carried to what 1.6.2 ships (beta ecd01803, the
// 1.6 line with the 024 HeroUI work on top): Launch graph 69 145 B on beta and
// 69 250 B with 024 (limit 68 000), the growth being 062 multi-creative launches
// and 064 assistant/credits. The entry chunk grew from 6 019 B to 6 715-6 746 B
// (ceiling 6 320) because healModuleCache (Cloudflare serving index.html for a
// chunk that has not arrived yet) must run before any lazy chunk can, so it lives
// in the entry on purpose. 070 T072 recalculated the baselines once, and the
// entry allowance (800 B) is inside the new entry baseline.
const RELEASE_162_LAUNCH_ALLOWANCE = 1_500;
// Shared/existing assets measured 103 921 B over the 053 base on the 1.6 line and
// 105 117 B with the 024 HeroUI work (allowance 53 500 B): no dependency was added
// since 1.5.9; the growth is 064 (workspace assistant, credits), 063 (transcript
// translation), 062, 058, 059 and the 024 inventory adoption.
const RELEASE_162_SHARED_ALLOWANCE = 53_000;
/*
 * 070 T072, the one recalculation 024 T143 was waiting for. Measured on the
 * 070 branch with `vite build` (2026-11-24):
 *
 * - before phase 9 (4c671a17): shared/existing 130 842 B over the 053 base
 *   (limit 106 500), largest chunk 144 421 B (the two dictionaries in one).
 *   Phases 1–8b moved the explorer, cabinet, tasks, launches, assistant,
 *   palette, accounts and catalog manager onto the inventory: +25.7 kB.
 * - after phase 9: 110 417 B. Removed: 8.1 kB of built CSS (team-tasks.css,
 *   a 2 740-line duplicate block in styles.css, 1 593 overridden declarations,
 *   425 rules nothing renders), 11.8 kB of dictionary text (478 keys no code
 *   reads), and the shim. The dictionaries load per language, so the largest
 *   chunk is the stylesheet (124 413 B) and a reader's first download is 152 kB
 *   smaller — though every asset still counts here.
 *
 * What is left over the 053 base is 070's net growth after its own cleanup:
 * 3 917 B, allowed as 4 000. No dependency was added.
 *
 * Phase 9b (2026-11-24) measured 6 986 B: +3 069 B on top, of which ≈1.4 kB is the
 * owner's two items taken into 070 after phase 9a (a drop with videos asks once and
 * trims on the agent — the explorer chunk; the download tab follows the app into the
 * space) and the rest the beta pass's fixes (inventory Table/Pagination/Select/Button,
 * accordion and empty-state steps, a language switch that shows it is loading, one
 * reconnect per screen, a failed upload that says why, the picker's storage state,
 * about 0.5 kB of CSS). A fresh scan found nothing left to cut without cutting those:
 * 0 dead CSS rules or overridden declarations, 0 unread dictionary keys; the unread
 * custom properties are the HeroUI/Tailwind bridge, read from the library's CSS.
 * Allowed as 7 000. No dependency was added.
 */
const RELEASE_070_SHARED_ALLOWANCE = 7_000;
/*
 * Beta 1.6.3, merged into 070 (2026-11-24, integration/1.6-polish 36b106ad): +601 B over the
 * measurement above — the catalog updater's stalled-background note and its repair, the
 * recovery client's lost-handle renewal, and the Drive-full error copy. Beta's own tree fits its
 * tolerance; on the merged tree the growth is its own line, not 070's. Allowed as 700.
 */
const RELEASE_163_SHARED_ALLOWANCE = 700;
/*
 * 070's owner pass on the beta (2026-11-25, phases 9в–9к): +4 348 B over the lines above on the
 * shared chunks. It is the owner's own list — the catalog manager's schedule picker and row put
 * back the way the owner had them, the explorer's video stage that opens at its final size and
 * plays, the selection bar in the boards' strip, the tools' pages redrawn (`tools.css`), and the
 * palette, sign-in, admin and task-editor sheets (`palette.css`, `auth.css`, `admin.css`,
 * `task-editor.css`) that took rules out of the big sheet into their own. No dependency was
 * added. Allowed as 4 500.
 */
const RELEASE_070_OWNER_PASS_SHARED_ALLOWANCE = 4_500;

/**
 * How far the total may drift before this fails.
 *
 * Not zero: a dependency's own patch release moves it by a kilobyte or two, and
 * a budget that fires on noise is one people learn to raise rather than respect.
 */
const TOLERANCE_PERCENT = 5;

interface Baseline {
  measured_at: string;
  total_gzip_bytes: number;
  entry_gzip_bytes: number;
  largest_gzip_bytes: number;
  /** Shared/existing assets as the check below computes them (070 T072). */
  existing_gzip_bytes: number;
}

interface AccountsBefore {
  source_sha: string;
  manifest: unknown;
  assets: Array<{ file: string; gzip_bytes: number; sha256: string }>;
  accounts: {
    source: string;
    exclusive_gzip_bytes: number;
    files: Array<{ file: string; gzip_bytes: number; sha256: string }>;
  };
}
interface Feature045Comparison {
  source_sha: string;
  integration_1_2_10: { shared_existing_incremental_allowance: number };
  authorization: {
    shared_existing_incremental_allowance: number;
    launch_exclusive_ceiling: number;
  };
  base_oxc: {
    launch_exclusive_gzip: number;
    shared_existing_gzip: number;
  };
}

/**
 * The window, its styles and what comes with them, over what a Mac already has of a space. 19 981 B in
 * CI at first, under 20 000; 20 078 B (run 51703557883) since the window says «Soty не відповідає» apart
 * from «Немає мережі». The coordinator allowed 20 200 on 2026-12-25; the ceiling of the whole stays.
 */
const SPACE_FOLDER_WINDOW_GZIP = 20_200;

/** Gzipped size of every built asset, plus the entry the document loads first. */
function measure() {
  const files = readdirSync(ASSETS).filter(name => /\.(?:js|css)$/u.test(name));
  let total = 0;
  let largest = 0;
  let entry = 0;
  let lazyLaunch = 0;
  let lazyLaunchChunks = 0;
  for (const name of files) {
    const file = path.join(ASSETS, name);
    if (!statSync(file).isFile()) continue;
    const size = gzipSync(readFileSync(file)).length;
    total += size;
    largest = Math.max(largest, size);
    if (/^LaunchSpace-.*\.js$/u.test(name)) {
      lazyLaunch += size;
      lazyLaunchChunks++;
    }
    // The entry chunk is the one Vite names `index-*.js`: it is what runs
    // before anything can be lazily loaded, so it is the number that decides
    // how long the first screen takes.
    if (/^index-.*\.js$/u.test(name)) entry = Math.max(entry, size);
  }
  return { total, largest, entry, lazyLaunch, lazyLaunchChunks, count: files.length };
}

describeRequiring(
  requirePath(
    'apps/web/dist/assets',
    MANIFEST,
    ACCOUNTS_BEFORE,
    FEATURE_045_COMPARISON,
    FEATURE_053_COMPARISON
  ),
  'download budget',
  () => {
    const baseline = JSON.parse(readFileSync(BASELINE, 'utf8')) as Baseline;

    it('measures something', () => {
      // A guard on the guard: an empty asset directory would make every
      // comparison below pass while measuring nothing.
      const measured = measure();
      expect(measured.count).toBeGreaterThan(3);
      expect(measured.total).toBeGreaterThan(50_000);
    });

    it('preserves ratchets with the explicit bounded 045 allocation and complete route graphs', () => {
      const measured = measure();
      const ceiling =
        Math.round(baseline.total_gzip_bytes * (1 + TOLERANCE_PERCENT / 100)) +
        FEATURE_087_SHARED_ALLOWANCE +
        FEATURE_086_TAIL_MEDIA_SHARED_ALLOWANCE +
        FEATURE_088_LAZY_SHARED_ALLOWANCE +
        FEATURE_086_ADMIN_LAZY_SHARED_ALLOWANCE +
        FEATURE_WARMUP_LAZY_SHARED_ALLOWANCE +
        FEATURE_091_LAZY_SHARED_ALLOWANCE +
        FEATURE_087_UPLOADS_LAZY_SHARED_ALLOWANCE +
        FEATURE_092_PALETTE_WARMUP_ALLOWANCE +
        FEATURE_HOLIDAY_LAZY_ALLOWANCE +
        FEATURE_HOLIDAY_FIRST_SCREEN_ALLOWANCE +
        FEATURE_UI_STABILITY_SHARED_ALLOWANCE +
        FEATURE_LINK_DROPS_SHARED_ALLOWANCE +
        FEATURE_LINKS_CLOSE_SHARED_ALLOWANCE +
        FEATURE_097_LANDING_EDITOR_SHARED_ALLOWANCE +
        FEATURE_SIDE_PANEL_SHARED_ALLOWANCE +
        FEATURE_SIDE_PANEL_WORDS_SHARED_ALLOWANCE +
        FEATURE_INSERTS_UNDO_SHARED_ALLOWANCE +
        FEATURE_FREE_TOOLS_SHARED_ALLOWANCE +
        FEATURE_START_PAGE_SHARED_ALLOWANCE +
        FEATURE_HIVE_HOME_SHARED_ALLOWANCE +
        FEATURE_WHATS_NEW_FIRST_SCREEN_ALLOWANCE +
        FEATURE_WHATS_NEW_LAZY_ALLOWANCE +
        FEATURE_STUDIO_LIMITS_SHARED_ALLOWANCE +
        FEATURE_HEADER_STATUS_SHARED_ALLOWANCE +
        FEATURE_LAUNCHES_FIX_SHARED_ALLOWANCE +
        FEATURE_IMAGES_UI +
        FEATURE_CATALOG_TRASH_SHARED_ALLOWANCE +
        FEATURE_CATALOGS_BULK_SHARED_ALLOWANCE +
        FEATURE_SMALL_GAPS +
        FEATURE_CATALOGS_TAIL_SHARED_ALLOWANCE +
        FEATURE_SPACE_DELETE +
        FEATURE_TEAM_POOL_SHARED_ALLOWANCE +
        FEATURE_RELEASE_FLAGS_SHARED_ALLOWANCE +
        FEATURE_FILES_PANE_SHARED_ALLOWANCE +
        FEATURE_STORAGE_VISIBLE_SHARED_ALLOWANCE +
        FEATURE_090_LAZY_ALLOWANCE +
        FEATURE_094_LAZY_ALLOWANCE +
        FEATURE_WATCH_BONUS_LAZY_ALLOWANCE +
        FEATURE_094_FIRST_SCREEN_ALLOWANCE +
        FEATURE_098_LAZY_ALLOWANCE +
        FEATURE_093_LAZY_ALLOWANCE +
        FEATURE_093_FIRST_SCREEN_ALLOWANCE +
        FEATURE_SPACE_FOLDER_LAZY_ALLOWANCE +
        FEATURE_SPACE_FOLDER_FIRST_SCREEN_ALLOWANCE +
        FEATURE_099_LAZY_ALLOWANCE +
        FEATURE_099_FIRST_SCREEN_ALLOWANCE +
        FEATURE_STUDIO_LANDINGS_LAZY_ALLOWANCE +
        FEATURE_SMALL_FIXES_24_ALLOWANCE +
        FEATURE_REFERRAL_CASH_LAZY_ALLOWANCE +
        FEATURE_BETA_2512_LAZY_ALLOWANCE +
        FEATURE_BETA_2512_2_LAZY_ALLOWANCE +
        FEATURE_BETA_2512_3_LAZY_ALLOWANCE +
        FEATURE_BETA_2512_4_LAZY_ALLOWANCE +
        FEATURE_STUDIO_BLUR_TOTAL_ALLOWANCE +
        FEATURE_REINSERT_CAPTIONS_TOTAL_ALLOWANCE +
        RELEASE_187_TOTAL_ALLOWANCE +
        FEATURE_100_101_SHARED_ALLOWANCE +
        FEATURE_BETA_189_SHARED_ALLOWANCE +
        FEATURE_STUDIO_189_SHARED_ALLOWANCE +
        FEATURE_STUDIO_189B_SHARED_ALLOWANCE +
        FEATURE_STUDIO_189C_SHARED_ALLOWANCE +
        FEATURE_UPLOAD_RESTART_SHARED_ALLOWANCE +
        PACKAGE_190_SHARED_ALLOWANCE +
        FEATURE_TEAM_PEOPLE_SHARED_ALLOWANCE +
        FEATURE_CLOSED_SPACE_EXIT_SHARED_ALLOWANCE +
        FEATURE_TEAM_POOL_POLISH_SHARED_ALLOWANCE +
        FEATURE_TEAM_FIXES_SHARED_ALLOWANCE +
        FEATURE_088_092_FIRST_SCREEN_ALLOWANCE +
        // The total holds the Launch graph too, so what 091 was allowed there is allowed here:
        // the same bytes, not a second allowance. Without it CI read 1 814 965 B (macOS) and
        // 1 815 085 B (Windows) against 1 813 555 B on 692660575, 1 410-1 530 B over.
        FEATURE_091_LAUNCH_ALLOWANCE +
        // And what 096 was allowed in the Launch graph, for the same reason.
        FEATURE_096_LAUNCH_ALLOWANCE +
        FEATURE_LAUNCHES_FIX_LAUNCH_ALLOWANCE +
        FEATURE_CATALOGS_BULK_LAUNCH_ALLOWANCE +
        FEATURE_CATALOGS_TAIL_LAUNCH_ALLOWANCE +
        FEATURE_TEAM_POOL_LAUNCH_ALLOWANCE +
        FEATURE_STUDIO_189_LAUNCH_ALLOWANCE +
        FEATURE_STUDIO_189B_LAUNCH_ALLOWANCE +
        FEATURE_STUDIO_189C_LAUNCH_ALLOWANCE +
        PACKAGE_190_LAUNCH_ALLOWANCE +
        FEATURE_TEAM_PEOPLE_LAUNCH_ALLOWANCE +
        FEATURE_SIDE_PANEL_WORDS_TOTAL_ALLOWANCE;
      const manifest: unknown = JSON.parse(readFileSync(MANIFEST, 'utf8'));
      const accounts = exclusiveLazyRouteAssets(manifest, ACCOUNT_ROUTE);
      const launches = exclusiveLazyRouteAssets(manifest, LAUNCH_ROUTE);
      const sizeOf = (file: string) => gzipSync(readFileSync(path.join(DIST, file))).length;
      const accountBytes = sumAssetBytes(accounts.files, sizeOf);
      const launchBytes = sumAssetBytes(launches.files, sizeOf);
      const before = JSON.parse(readFileSync(ACCOUNTS_BEFORE, 'utf8')) as AccountsBefore;
      const feature045 = JSON.parse(
        readFileSync(FEATURE_045_COMPARISON, 'utf8')
      ) as Feature045Comparison;
      expect(feature045.source_sha).toBe('b0c0077b6b95f43f54daa32912052e2e7a7e953a');
      expect(feature045.authorization.shared_existing_incremental_allowance).toBe(20_000);
      expect(feature045.integration_1_2_10.shared_existing_incremental_allowance).toBe(
        FEATURE_045_INCREMENTAL_ALLOWANCE
      );
      expect(feature045.authorization.launch_exclusive_ceiling).toBe(48_000);
      expect(feature045.base_oxc.launch_exclusive_gzip).toBe(44_680);
      expect(feature045.base_oxc.shared_existing_gzip).toBe(998_034);
      const beforeGraph = exclusiveLazyRouteAssets(before.manifest, ACCOUNT_ROUTE);
      expect(before.source_sha).toBe('4c392f6316a0a6ad1f02e4acc0b30bb1df91e10b');
      expect(before.accounts.source).toBe(ACCOUNT_ROUTE);
      expect(before.accounts.files.length).toBeGreaterThan(0);
      expect(new Set(before.accounts.files.map(file => file.file)).size).toBe(
        before.accounts.files.length
      );
      expect(before.accounts.files.map(file => file.file).sort()).toEqual(beforeGraph.files);
      for (const file of before.accounts.files) {
        expect(file.sha256).toMatch(/^[a-f0-9]{64}$/u);
        expect(Number.isSafeInteger(file.gzip_bytes) && file.gzip_bytes > 0).toBe(true);
        expect(before.assets.filter(asset => asset.file === file.file)).toEqual([file]);
      }
      expect(before.accounts.exclusive_gzip_bytes).toBe(
        before.accounts.files.reduce((sum, file) => sum + file.gzip_bytes, 0)
      );
      // Only the growth of the COMPLETE exclusive Accounts graph is exempted.
      // Its complete pre038 cost remains charged globally, including old private
      // dependencies. Shared dependencies, orphan assets and all other routes
      // remain charged in full. 045 adds only the explicit owner-approved
      // allowance below; the old baseline and its 5% tolerance remain fixed.
      const accountsIncrement = Math.max(0, accountBytes - before.accounts.exclusive_gzip_bytes);
      const existingBytes = measured.total - launchBytes - accountsIncrement;
      expect(accounts.files.filter(file => launches.files.includes(file))).toEqual([]);
      expect(measured.lazyLaunchChunks).toBe(1);
      expect(measured.lazyLaunch).toBe(sizeOf(launches.rootFile));
      // Soft from here on: one run names every sum that is over, not only the first one.
      expect
        .soft(
          measured.lazyLaunch,
          `Launch root chunk ${measured.lazyLaunch}B over ${LAUNCH_ROOT_CEILING}B`
        )
        .toBeLessThanOrEqual(LAUNCH_ROOT_CEILING);
      expect
        .soft(launchBytes, `Launch exclusive graph ${launchBytes}B`)
        .toBeLessThanOrEqual(
          LAUNCH_EXCLUSIVE_CEILING +
            FEATURE_053_LAUNCH_ALLOWANCE +
            RELEASE_159_LAUNCH_ALLOWANCE +
            RELEASE_162_LAUNCH_ALLOWANCE +
            RELEASE_181_LAUNCH_ALLOWANCE +
            PERF_LAUNCH_UX_ALLOWANCE +
            BASE_A4CDEAF8_LAUNCH_ALLOWANCE +
            RELEASE_182_LAUNCH_ALLOWANCE +
            FEATURE_087_LAUNCH_ALLOWANCE +
            FEATURE_089_LAUNCH_ALLOWANCE +
            FEATURE_091_LAUNCH_ALLOWANCE +
            FEATURE_096_LAUNCH_ALLOWANCE +
            FEATURE_LAUNCHES_FIX_LAUNCH_ALLOWANCE +
            FEATURE_CATALOGS_BULK_LAUNCH_ALLOWANCE +
            FEATURE_CATALOGS_TAIL_LAUNCH_ALLOWANCE +
            FEATURE_TEAM_POOL_LAUNCH_ALLOWANCE +
            FEATURE_STUDIO_189_LAUNCH_ALLOWANCE +
            FEATURE_STUDIO_189B_LAUNCH_ALLOWANCE +
            FEATURE_STUDIO_189C_LAUNCH_ALLOWANCE +
            PACKAGE_190_LAUNCH_ALLOWANCE +
            FEATURE_TEAM_PEOPLE_LAUNCH_ALLOWANCE
        );
      const feature053 = JSON.parse(readFileSync(FEATURE_053_COMPARISON, 'utf8')) as {
        base_source: string;
        baseline: {
          launch_exclusive_gzip: number;
          shared_existing_gzip: number;
          lockfile_sha256: string;
        };
        feature: { lockfile_sha256: string };
      };
      expect(feature053.base_source).toBe('2d616995');
      expect(feature053.baseline.launch_exclusive_gzip).toBe(54_291);
      expect(feature053.baseline.shared_existing_gzip).toBe(1_081_860);
      expect(feature053.baseline.lockfile_sha256).toBe(feature053.feature.lockfile_sha256);
      expect
        .soft(
          Math.max(0, launchBytes - feature053.baseline.launch_exclusive_gzip),
          `Launch graph ${launchBytes}B over the 053 base ${feature053.baseline.launch_exclusive_gzip}B`
        )
        .toBeLessThanOrEqual(
          FEATURE_053_LAUNCH_INCREMENT_CEILING +
            RELEASE_159_LAUNCH_ALLOWANCE +
            RELEASE_162_LAUNCH_ALLOWANCE +
            RELEASE_181_LAUNCH_ALLOWANCE +
            PERF_LAUNCH_UX_ALLOWANCE +
            BASE_A4CDEAF8_LAUNCH_ALLOWANCE +
            RELEASE_182_LAUNCH_ALLOWANCE +
            FEATURE_087_LAUNCH_ALLOWANCE +
            FEATURE_089_LAUNCH_ALLOWANCE +
            FEATURE_091_LAUNCH_ALLOWANCE +
            FEATURE_096_LAUNCH_ALLOWANCE +
            FEATURE_LAUNCHES_FIX_LAUNCH_ALLOWANCE +
            FEATURE_CATALOGS_BULK_LAUNCH_ALLOWANCE +
            FEATURE_CATALOGS_TAIL_LAUNCH_ALLOWANCE +
            FEATURE_TEAM_POOL_LAUNCH_ALLOWANCE +
            FEATURE_STUDIO_189_LAUNCH_ALLOWANCE +
            FEATURE_STUDIO_189B_LAUNCH_ALLOWANCE +
            FEATURE_STUDIO_189C_LAUNCH_ALLOWANCE +
            PACKAGE_190_LAUNCH_ALLOWANCE +
            FEATURE_TEAM_PEOPLE_LAUNCH_ALLOWANCE
        );
      expect
        .soft(
          Math.max(0, existingBytes - feature053.baseline.shared_existing_gzip),
          `shared/existing ${existingBytes}B over the 053 base ${feature053.baseline.shared_existing_gzip}B`
        )
        .toBeLessThanOrEqual(
          FEATURE_053_SHARED_ALLOWANCE +
            RELEASE_159_SHARED_ALLOWANCE +
            RELEASE_162_SHARED_ALLOWANCE +
            RELEASE_070_SHARED_ALLOWANCE +
            RELEASE_163_SHARED_ALLOWANCE +
            RELEASE_070_OWNER_PASS_SHARED_ALLOWANCE +
            RELEASE_181_SHARED_ALLOWANCE +
            BASE_A4CDEAF8_SHARED_ALLOWANCE +
            PERF_LAUNCH_UX_SHARED_ALLOWANCE +
            RELEASE_182_SHARED_ALLOWANCE +
            MATERIAL_TAGS_SHARED_ALLOWANCE +
            RELEASE_186_SHARED_ALLOWANCE +
            FEATURE_INSERTS_SHARED_ALLOWANCE +
            FEATURE_087_SHARED_ALLOWANCE +
            FEATURE_086_TAIL_MEDIA_SHARED_ALLOWANCE +
            FEATURE_088_LAZY_SHARED_ALLOWANCE +
            FEATURE_086_ADMIN_LAZY_SHARED_ALLOWANCE +
            FEATURE_WARMUP_LAZY_SHARED_ALLOWANCE +
            FEATURE_091_LAZY_SHARED_ALLOWANCE +
            FEATURE_087_UPLOADS_LAZY_SHARED_ALLOWANCE +
            FEATURE_092_PALETTE_WARMUP_ALLOWANCE +
            FEATURE_HOLIDAY_LAZY_ALLOWANCE +
            FEATURE_HOLIDAY_FIRST_SCREEN_ALLOWANCE +
            FEATURE_UI_STABILITY_SHARED_ALLOWANCE +
            FEATURE_LINK_DROPS_SHARED_ALLOWANCE +
            FEATURE_LINKS_CLOSE_SHARED_ALLOWANCE +
            FEATURE_097_LANDING_EDITOR_SHARED_ALLOWANCE +
            FEATURE_SIDE_PANEL_SHARED_ALLOWANCE +
            FEATURE_SIDE_PANEL_WORDS_SHARED_ALLOWANCE +
            FEATURE_INSERTS_UNDO_SHARED_ALLOWANCE +
            FEATURE_FREE_TOOLS_SHARED_ALLOWANCE +
            FEATURE_START_PAGE_SHARED_ALLOWANCE +
            FEATURE_HIVE_HOME_SHARED_ALLOWANCE +
            FEATURE_WHATS_NEW_FIRST_SCREEN_ALLOWANCE +
            FEATURE_WHATS_NEW_LAZY_ALLOWANCE +
            FEATURE_STUDIO_LIMITS_SHARED_ALLOWANCE +
            FEATURE_HEADER_STATUS_SHARED_ALLOWANCE +
            FEATURE_LAUNCHES_FIX_SHARED_ALLOWANCE +
            FEATURE_IMAGES_UI +
            FEATURE_CATALOG_TRASH_SHARED_ALLOWANCE +
            FEATURE_CATALOGS_BULK_SHARED_ALLOWANCE +
            FEATURE_SMALL_GAPS +
            FEATURE_CATALOGS_TAIL_SHARED_ALLOWANCE +
            FEATURE_SPACE_DELETE +
            FEATURE_TEAM_POOL_SHARED_ALLOWANCE +
            FEATURE_RELEASE_FLAGS_SHARED_ALLOWANCE +
            FEATURE_FILES_PANE_SHARED_ALLOWANCE +
            FEATURE_STORAGE_VISIBLE_SHARED_ALLOWANCE +
            FEATURE_090_LAZY_ALLOWANCE +
            FEATURE_094_LAZY_ALLOWANCE +
            FEATURE_WATCH_BONUS_LAZY_ALLOWANCE +
            FEATURE_094_FIRST_SCREEN_ALLOWANCE +
            FEATURE_098_LAZY_ALLOWANCE +
            FEATURE_093_LAZY_ALLOWANCE +
            FEATURE_093_FIRST_SCREEN_ALLOWANCE +
            FEATURE_SPACE_FOLDER_LAZY_ALLOWANCE +
            FEATURE_SPACE_FOLDER_FIRST_SCREEN_ALLOWANCE +
            FEATURE_099_LAZY_ALLOWANCE +
            FEATURE_099_FIRST_SCREEN_ALLOWANCE +
            FEATURE_STUDIO_LANDINGS_LAZY_ALLOWANCE +
            FEATURE_SMALL_FIXES_24_ALLOWANCE +
            FEATURE_REFERRAL_CASH_LAZY_ALLOWANCE +
            FEATURE_BETA_2512_LAZY_ALLOWANCE +
            FEATURE_BETA_2512_2_LAZY_ALLOWANCE +
            FEATURE_BETA_2512_3_LAZY_ALLOWANCE +
            FEATURE_BETA_2512_4_LAZY_ALLOWANCE +
            FEATURE_STUDIO_BLUR_053_ALLOWANCE +
            FEATURE_REINSERT_CAPTIONS_SHARED_ALLOWANCE +
            FEATURE_100_101_SHARED_ALLOWANCE +
            FEATURE_BETA_189_SHARED_ALLOWANCE +
            FEATURE_STUDIO_189_SHARED_ALLOWANCE +
            FEATURE_STUDIO_189B_SHARED_ALLOWANCE +
            FEATURE_STUDIO_189C_SHARED_ALLOWANCE +
            FEATURE_UPLOAD_RESTART_SHARED_ALLOWANCE +
            PACKAGE_190_SHARED_ALLOWANCE +
            FEATURE_TEAM_PEOPLE_SHARED_ALLOWANCE +
            FEATURE_CLOSED_SPACE_EXIT_SHARED_ALLOWANCE +
            FEATURE_TEAM_POOL_POLISH_SHARED_ALLOWANCE +
            FEATURE_TEAM_FIXES_SHARED_ALLOWANCE +
            RELEASE_187_SHARED_ALLOWANCE +
            FEATURE_088_092_FIRST_SCREEN_ALLOWANCE
        );
      if (
        typeof manifest !== 'object' ||
        !manifest ||
        !(BATCH_ROUTE in manifest) ||
        !(LAUNCH_ROUTE in manifest)
      )
        throw new Error('Batch lazy route missing');
      expect(manifest[BATCH_ROUTE]).toMatchObject({ isDynamicEntry: true });
      expect(manifest[LAUNCH_ROUTE]).toMatchObject({
        dynamicImports: expect.arrayContaining([BATCH_ROUTE])
      });
      expect
        .soft(accountBytes, `Accounts exclusive graph ${accountBytes}B`)
        .toBeLessThanOrEqual(ACCOUNTS_EXCLUSIVE_CEILING);
      expect
        .soft(accountsIncrement, `Accounts increment ${accountsIncrement}B`)
        .toBeLessThanOrEqual(ACCOUNTS_INCREMENTAL_ALLOWANCE);
      const feature045Increment = Math.max(
        0,
        existingBytes - feature045.base_oxc.shared_existing_gzip
      );
      expect
        .soft(
          feature045Increment,
          `shared/existing growth from clean 045 base: ${feature045Increment}B; 1.3.0 relative cap ${RELEASE_130_SHARED_GROWTH_CEILING}B plus 053 ${FEATURE_053_SHARED_ALLOWANCE}B`
        )
        .toBeLessThanOrEqual(
          RELEASE_130_SHARED_GROWTH_CEILING +
            FEATURE_053_SHARED_ALLOWANCE +
            RELEASE_159_SHARED_ALLOWANCE +
            RELEASE_162_SHARED_ALLOWANCE +
            RELEASE_070_SHARED_ALLOWANCE +
            RELEASE_163_SHARED_ALLOWANCE +
            RELEASE_070_OWNER_PASS_SHARED_ALLOWANCE +
            RELEASE_181_SHARED_ALLOWANCE +
            BASE_A4CDEAF8_SHARED_ALLOWANCE +
            PERF_LAUNCH_UX_SHARED_ALLOWANCE +
            RELEASE_182_SHARED_ALLOWANCE +
            MATERIAL_TAGS_SHARED_ALLOWANCE +
            RELEASE_186_SHARED_ALLOWANCE +
            FEATURE_INSERTS_SHARED_ALLOWANCE +
            FEATURE_087_SHARED_ALLOWANCE +
            FEATURE_086_TAIL_MEDIA_SHARED_ALLOWANCE +
            FEATURE_088_LAZY_SHARED_ALLOWANCE +
            FEATURE_086_ADMIN_LAZY_SHARED_ALLOWANCE +
            FEATURE_WARMUP_LAZY_SHARED_ALLOWANCE +
            FEATURE_091_LAZY_SHARED_ALLOWANCE +
            FEATURE_087_UPLOADS_LAZY_SHARED_ALLOWANCE +
            FEATURE_092_PALETTE_WARMUP_ALLOWANCE +
            FEATURE_HOLIDAY_LAZY_ALLOWANCE +
            FEATURE_HOLIDAY_FIRST_SCREEN_ALLOWANCE +
            FEATURE_UI_STABILITY_SHARED_ALLOWANCE +
            FEATURE_LINK_DROPS_SHARED_ALLOWANCE +
            FEATURE_LINKS_CLOSE_SHARED_ALLOWANCE +
            FEATURE_097_LANDING_EDITOR_SHARED_ALLOWANCE +
            FEATURE_SIDE_PANEL_SHARED_ALLOWANCE +
            FEATURE_SIDE_PANEL_WORDS_SHARED_ALLOWANCE +
            FEATURE_INSERTS_UNDO_SHARED_ALLOWANCE +
            FEATURE_FREE_TOOLS_SHARED_ALLOWANCE +
            FEATURE_START_PAGE_SHARED_ALLOWANCE +
            FEATURE_HIVE_HOME_SHARED_ALLOWANCE +
            FEATURE_WHATS_NEW_FIRST_SCREEN_ALLOWANCE +
            FEATURE_WHATS_NEW_LAZY_ALLOWANCE +
            FEATURE_STUDIO_LIMITS_SHARED_ALLOWANCE +
            FEATURE_HEADER_STATUS_SHARED_ALLOWANCE +
            FEATURE_LAUNCHES_FIX_SHARED_ALLOWANCE +
            FEATURE_IMAGES_UI +
            FEATURE_CATALOG_TRASH_SHARED_ALLOWANCE +
            FEATURE_CATALOGS_BULK_SHARED_ALLOWANCE +
            FEATURE_SMALL_GAPS +
            FEATURE_CATALOGS_TAIL_SHARED_ALLOWANCE +
            FEATURE_SPACE_DELETE +
            FEATURE_TEAM_POOL_SHARED_ALLOWANCE +
            FEATURE_RELEASE_FLAGS_SHARED_ALLOWANCE +
            FEATURE_FILES_PANE_SHARED_ALLOWANCE +
            FEATURE_STORAGE_VISIBLE_SHARED_ALLOWANCE +
            FEATURE_090_LAZY_ALLOWANCE +
            FEATURE_094_LAZY_ALLOWANCE +
            FEATURE_WATCH_BONUS_LAZY_ALLOWANCE +
            FEATURE_094_FIRST_SCREEN_ALLOWANCE +
            FEATURE_098_LAZY_ALLOWANCE +
            FEATURE_093_LAZY_ALLOWANCE +
            FEATURE_093_FIRST_SCREEN_ALLOWANCE +
            FEATURE_SPACE_FOLDER_LAZY_ALLOWANCE +
            FEATURE_SPACE_FOLDER_FIRST_SCREEN_ALLOWANCE +
            FEATURE_099_LAZY_ALLOWANCE +
            FEATURE_099_FIRST_SCREEN_ALLOWANCE +
            FEATURE_STUDIO_LANDINGS_LAZY_ALLOWANCE +
            FEATURE_SMALL_FIXES_24_ALLOWANCE +
            FEATURE_REFERRAL_CASH_LAZY_ALLOWANCE +
            FEATURE_BETA_2512_LAZY_ALLOWANCE +
            FEATURE_BETA_2512_2_LAZY_ALLOWANCE +
            FEATURE_BETA_2512_3_LAZY_ALLOWANCE +
            FEATURE_BETA_2512_4_LAZY_ALLOWANCE +
            FEATURE_STUDIO_BLUR_045_GROWTH_ALLOWANCE +
            FEATURE_REINSERT_CAPTIONS_SHARED_ALLOWANCE +
            FEATURE_100_101_SHARED_ALLOWANCE +
            FEATURE_BETA_189_SHARED_ALLOWANCE +
            FEATURE_STUDIO_189_SHARED_ALLOWANCE +
            FEATURE_STUDIO_189B_SHARED_ALLOWANCE +
            FEATURE_STUDIO_189C_SHARED_ALLOWANCE +
            FEATURE_UPLOAD_RESTART_SHARED_ALLOWANCE +
            PACKAGE_190_SHARED_ALLOWANCE +
            FEATURE_TEAM_PEOPLE_SHARED_ALLOWANCE +
            FEATURE_CLOSED_SPACE_EXIT_SHARED_ALLOWANCE +
            FEATURE_TEAM_POOL_POLISH_SHARED_ALLOWANCE +
            FEATURE_TEAM_FIXES_SHARED_ALLOWANCE +
            RELEASE_187_SHARED_ALLOWANCE +
            FEATURE_088_092_FIRST_SCREEN_ALLOWANCE
        );
      // The allowances that used to stack on the 2026-10-09 total (045, 047+049, 053,
      // 1.5.9, 1.6.2) are inside the 070 T072 recalculation; what stays tight are the
      // 045- and 053-relative checks above, and this ratchet on what was measured then.
      // 087 adds its allowance here as well: a baseline recorded anew would loosen both
      // ratchets by 143 kB, twice what the Studio needs.
      const existingCeiling =
        Math.round(baseline.existing_gzip_bytes * (1 + TOLERANCE_PERCENT / 100)) +
        FEATURE_087_SHARED_ALLOWANCE +
        FEATURE_086_TAIL_MEDIA_SHARED_ALLOWANCE +
        FEATURE_088_LAZY_SHARED_ALLOWANCE +
        FEATURE_086_ADMIN_LAZY_SHARED_ALLOWANCE +
        FEATURE_WARMUP_LAZY_SHARED_ALLOWANCE +
        FEATURE_091_LAZY_SHARED_ALLOWANCE +
        FEATURE_087_UPLOADS_LAZY_SHARED_ALLOWANCE +
        FEATURE_092_PALETTE_WARMUP_ALLOWANCE +
        FEATURE_HOLIDAY_LAZY_ALLOWANCE +
        FEATURE_HOLIDAY_FIRST_SCREEN_ALLOWANCE +
        FEATURE_UI_STABILITY_SHARED_ALLOWANCE +
        FEATURE_LINK_DROPS_SHARED_ALLOWANCE +
        FEATURE_LINKS_CLOSE_SHARED_ALLOWANCE +
        FEATURE_097_LANDING_EDITOR_SHARED_ALLOWANCE +
        FEATURE_SIDE_PANEL_SHARED_ALLOWANCE +
        FEATURE_SIDE_PANEL_WORDS_SHARED_ALLOWANCE +
        FEATURE_INSERTS_UNDO_SHARED_ALLOWANCE +
        FEATURE_FREE_TOOLS_SHARED_ALLOWANCE +
        FEATURE_START_PAGE_SHARED_ALLOWANCE +
        FEATURE_HIVE_HOME_SHARED_ALLOWANCE +
        FEATURE_WHATS_NEW_FIRST_SCREEN_ALLOWANCE +
        FEATURE_WHATS_NEW_LAZY_ALLOWANCE +
        FEATURE_STUDIO_LIMITS_SHARED_ALLOWANCE +
        FEATURE_HEADER_STATUS_SHARED_ALLOWANCE +
        FEATURE_LAUNCHES_FIX_SHARED_ALLOWANCE +
        FEATURE_IMAGES_UI +
        FEATURE_CATALOG_TRASH_SHARED_ALLOWANCE +
        FEATURE_CATALOGS_BULK_SHARED_ALLOWANCE +
        FEATURE_SMALL_GAPS +
        FEATURE_CATALOGS_TAIL_SHARED_ALLOWANCE +
        FEATURE_SPACE_DELETE +
        FEATURE_TEAM_POOL_SHARED_ALLOWANCE +
        FEATURE_RELEASE_FLAGS_SHARED_ALLOWANCE +
        FEATURE_FILES_PANE_SHARED_ALLOWANCE +
        FEATURE_STORAGE_VISIBLE_SHARED_ALLOWANCE +
        FEATURE_090_LAZY_ALLOWANCE +
        FEATURE_094_LAZY_ALLOWANCE +
        FEATURE_WATCH_BONUS_LAZY_ALLOWANCE +
        FEATURE_094_FIRST_SCREEN_ALLOWANCE +
        FEATURE_098_LAZY_ALLOWANCE +
        FEATURE_093_LAZY_ALLOWANCE +
        FEATURE_093_FIRST_SCREEN_ALLOWANCE +
        FEATURE_SPACE_FOLDER_LAZY_ALLOWANCE +
        FEATURE_SPACE_FOLDER_FIRST_SCREEN_ALLOWANCE +
        FEATURE_099_LAZY_ALLOWANCE +
        FEATURE_099_FIRST_SCREEN_ALLOWANCE +
        FEATURE_STUDIO_LANDINGS_LAZY_ALLOWANCE +
        FEATURE_SMALL_FIXES_24_ALLOWANCE +
        FEATURE_REFERRAL_CASH_LAZY_ALLOWANCE +
        FEATURE_BETA_2512_LAZY_ALLOWANCE +
        FEATURE_BETA_2512_2_LAZY_ALLOWANCE +
        FEATURE_BETA_2512_3_LAZY_ALLOWANCE +
        FEATURE_BETA_2512_4_LAZY_ALLOWANCE +
        FEATURE_STUDIO_BLUR_SHARED_ALLOWANCE +
        FEATURE_REINSERT_CAPTIONS_SHARED_ALLOWANCE +
        FEATURE_100_101_SHARED_ALLOWANCE +
        FEATURE_BETA_189_SHARED_ALLOWANCE +
        FEATURE_STUDIO_189_SHARED_ALLOWANCE +
        FEATURE_STUDIO_189B_SHARED_ALLOWANCE +
        FEATURE_STUDIO_189C_SHARED_ALLOWANCE +
        FEATURE_UPLOAD_RESTART_SHARED_ALLOWANCE +
        PACKAGE_190_SHARED_ALLOWANCE +
        FEATURE_TEAM_PEOPLE_SHARED_ALLOWANCE +
        FEATURE_CLOSED_SPACE_EXIT_SHARED_ALLOWANCE +
        FEATURE_TEAM_POOL_POLISH_SHARED_ALLOWANCE +
        FEATURE_TEAM_FIXES_SHARED_ALLOWANCE +
        RELEASE_187_SHARED_ALLOWANCE +
        FEATURE_088_092_FIRST_SCREEN_ALLOWANCE;
      expect
        .soft(
          existingBytes,
          `shared/existing assets: ${existingBytes}B; total ${measured.total}B minus Launch graph ${launchBytes}B and explicit038increment ${accountsIncrement}B; recalculated ratchet ${existingCeiling}B (total ${ceiling}B)`
        )
        .toBeLessThanOrEqual(existingCeiling);
      expect
        .soft(measured.total, `total ${measured.total}B over the ratchet ${ceiling}B`)
        .toBeLessThanOrEqual(ceiling);
    });

    it('has not grown the entry chunk beyond tolerance', () => {
      const measured = measure();
      const ceiling = Math.round(baseline.entry_gzip_bytes * (1 + TOLERANCE_PERCENT / 100));
      // The entry is what runs before any lazy chunk can, so it is the number
      // that decides how long the first screen takes on a slow connection.
      expect(
        measured.entry,
        `entry chunk grew from ${baseline.entry_gzip_bytes} to ${measured.entry} bytes`
      ).toBeLessThanOrEqual(ceiling);
    });

    it('keeps the demos of the start page out of reach of a person who is signed in', () => {
      // Nothing but the guests' page leads to them: their files are exclusive to that lazy route.
      const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8')) as Record<
        string,
        { file: string; css?: string[]; imports?: string[]; dynamicImports?: string[] }
      >;
      const guests = exclusiveLazyRouteAssets(manifest, 'src/PublicHomePage.tsx').files;
      for (const demo of [
        'src/hive/wall-scene.ts',
        'src/hive/show/HiveStage.tsx',
        'src/hive/show/HiveSpace.tsx'
      ]) {
        const chunk = manifest[demo];
        expect(chunk, `${demo} is a chunk of its own`).toBeDefined();
        expect(guests).toEqual(expect.arrayContaining([chunk!.file, ...(chunk!.css ?? [])]));
        expect(manifest['src/PublicHomePage.tsx']?.imports ?? []).not.toContain(demo);
      }
    });

    it.each([
      ['the delete window', 'delete-window'],
      ['the pool of a team', 'team-pool']
    ])('keeps %s off the space’s first screen', (_, name) => {
      // A static import of it from the explorer would fold it back into the first screen's files.
      const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8')) as Record<
        string,
        { file: string; name?: string; isEntry?: boolean; imports?: string[] }
      >;
      const own = Object.keys(manifest).find(key => manifest[key]!.name === name);
      expect(own, 'it has a chunk of its own').toBeDefined();
      const loaded = new Set<string>();
      const visit = (key: string) => {
        if (!loaded.has(key)) {
          loaded.add(key);
          manifest[key]?.imports?.forEach(visit);
        }
      };
      for (const key of Object.keys(manifest)) if (manifest[key]!.isEntry) visit(key);
      for (const root of [
        'src/ProtectedSoty.tsx',
        'src/team/TeamSpace.tsx',
        'src/team/workspace/WorkspaceShell.tsx',
        'src/team/explorer/ExplorerShell.tsx'
      ]) {
        expect(manifest[root], `${root} is a chunk`).toBeDefined();
        visit(root);
      }
      expect([...loaded]).not.toContain(own);
    });

    it('fetches the window of «Відкрити як папку» only where a program serves folders', () => {
      const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8')) as Record<
        string,
        { file: string; css?: string[]; isEntry?: boolean; imports?: string[] }
      >;
      const reach = (roots: string[], before = new Set<string>()) => {
        const seen = new Set<string>();
        const visit = (key: string) => {
          if (!seen.has(key) && !before.has(key)) {
            seen.add(key);
            manifest[key]?.imports?.forEach(visit);
          }
        };
        roots.forEach(visit);
        return seen;
      };
      const firstScreen = reach([
        ...Object.keys(manifest).filter(key => manifest[key]!.isEntry),
        'src/ProtectedSoty.tsx',
        'src/team/TeamSpace.tsx',
        'src/team/workspace/WorkspaceShell.tsx',
        'src/team/explorer/ExplorerShell.tsx'
      ]);
      const entry = 'src/team/space-folder/SpaceFolderEntry.tsx';
      const layer = 'src/team/space-folder/SpaceFolderLayer.tsx';
      for (const part of [entry, layer, 'src/team/space-folder/SignOutGuard.tsx']) {
        expect(manifest[part], `${part} is a chunk of its own`).toBeDefined();
        expect([...firstScreen]).not.toContain(part);
      }
      const onMac = reach([entry], firstScreen);
      expect([...onMac], 'the window waits for a program').not.toContain(layer);
      const files = new Set(
        [...reach([layer], new Set([...firstScreen, ...onMac]))].flatMap(key => [
          manifest[key]!.file,
          ...(manifest[key]!.css ?? [])
        ])
      );
      const bytes = [...files].reduce(
        (sum, file) => sum + gzipSync(readFileSync(path.join(DIST, file))).length,
        0
      );
      expect(bytes, `the window comes with ${bytes} bytes of its own`).toBeLessThanOrEqual(
        SPACE_FOLDER_WINDOW_GZIP
      );
    });

    it("names the entry's static chunks in index.html, so the browser fetches them in parallel", () => {
      // The preload plugin may shorten the lists inside chunks, never the page's own tags: without
      // them the browser finds each level only after parsing the one above (a waterfall).
      const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8')) as Record<
        string,
        { isEntry?: boolean; file: string; imports?: string[] }
      >;
      const entry = Object.values(manifest).find(item => item.isEntry);
      const html = readFileSync(path.join(DIST, 'index.html'), 'utf8');
      const tags = (html.match(/<link rel="modulepreload"/g) ?? []).length;
      expect(
        tags,
        `index.html has ${tags} modulepreload tags for ${entry?.imports?.length ?? 0} static imports`
      ).toBeGreaterThanOrEqual(Math.floor((entry?.imports?.length ?? 0) * 0.8));
    });

    it('has not grown the largest single chunk beyond tolerance', () => {
      const measured = measure();
      const ceiling = Math.round(baseline.largest_gzip_bytes * (1 + TOLERANCE_PERCENT / 100));
      expect(
        measured.largest,
        `largest chunk grew from ${baseline.largest_gzip_bytes} to ${measured.largest} bytes`
      ).toBeLessThanOrEqual(ceiling);
    });
  }
);
