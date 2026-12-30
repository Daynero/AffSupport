import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const TEST_DIRECTORY = path.join(import.meta.dirname, '.');

// Read once, while this file is collected: some 1,500 files off a cold USB disk took longer
// than a test's timeout when each test read them for itself.
const SOURCES = new Map(
  readdirSync(TEST_DIRECTORY)
    .filter(name => name.endsWith('.test.ts') || name.endsWith('.test.tsx'))
    .sort()
    .map(name => [name, readFileSync(path.join(TEST_DIRECTORY, name), 'utf8')])
);

const testFiles = (): string[] => [...SOURCES.keys()];
const read = (name: string): string => SOURCES.get(name) ?? '';

/**
 * Sleeping is legitimate in exactly two shapes, and both are about the code
 * under test rather than about this suite waiting for it.
 *
 * A stub that stands in for real work has to take a measurable amount of time,
 * or "these two ran at once" is unobservable. And a `setTimeout(…, 0)` is a
 * macrotask yield, not a delay — it is how you let a queued microtask drain
 * before asserting nothing else happened.
 */
const SLEEP_IS_THE_POINT: Record<string, string> = {
  'back-closes.test.tsx':
    'a step the surface takes back by itself: that no second one follows is the assertion',
  'catalog-image-sharing.test.ts':
    'fake provider latency proves bounded concurrency, wave duration and receipt draining',
  'catalog-sync.test.ts': 'a staggered delay that is the ordering assertion',
  'catalog-video-r2-permit.test.ts':
    'readbacks that hold the lane for a while — one at a time, in arrival order, is the assertion',
  'entitlement.test.ts':
    'the first re-read has to pass before asserting that nobody was signed back in',
  'explorer-companion-paging.test.tsx':
    'the assertion is that no further page is asked for: there is nothing to wait for, only time to give',
  'inserts-editor.test.tsx':
    'a removed montage is not written again: the moment a change is written at has to pass first',
  'launch-recovery.test.ts':
    'an execution that takes time, so that the peak of generations run at once is the assertion',
  'quick-catalog-admission.test.ts':
    'a claim that takes time, so that two lanes overlapping within the product budget is the assertion',
  'recovery-many-spaces.test.ts':
    'a credential store and a server that take time, on the fake clock, are the scenario',
  'restitch-multi-variation-reuse.test.ts':
    'a stub tool that holds two variations in the body build at once to prove they share one',
  'restitch-outage-converge.test.ts': 'fake-clock outage windows that are the scenario under test',
  'restitch-outage-livelock.test.ts': 'fake-clock outage windows that are the scenario under test',
  'restitch-outage-recovery.test.ts':
    'a short settle proving that no further resume or redeem happens after a final answer',
  'task-filter-follows-edits.test.tsx': 'a debounce window that is the assertion',
  'compressor-activity.test.ts':
    'a stub encoder that has to hold the activity long enough to observe',
  'landing-preview-catalog.test.ts': 'a stub renderer whose overlap is the assertion',
  'landing-preview-concurrency.test.ts': 'a stub renderer whose overlap is the assertion',
  'media-actions.test.ts': 'a stub converter that measures peak concurrency',
  'power-shared-budget.test.ts': 'a real sampling interval — the test measures the sampler',
  'agent-http.test.ts': 'a grace period after aborting a stream, before asserting cleanup',
  'agent-shutdown-streams.test.ts':
    'a bounded wait proving that app.close() does not resolve while a stream is open',
  'pairing-token-boot.test.ts': 'a zero-delay macrotask yield for a BroadcastChannel delivery',
  'journal-forwarder.test.ts': 'a zero-delay macrotask yield for the lazily imported agent client',
  'session-handoff-screens.test.tsx': 'a zero-delay yield before asserting no navigation happened',
  'team-ux-feedback.test.tsx': 'a delay before asserting a toast did not re-fire',
  'team-ux-navigation.test.tsx':
    'a delay before asserting a closed workspace armed no further section poll',
  'team-restitch-prepare.test.ts':
    'a stub probe whose overlap, and its cut-off mid-way, are the assertions',
  'team-bridge.test.ts': 'a wait past the watchdog budget while paused, to show the clock stopped',
  'team-batch-queue.test.tsx': 'a delay before asserting a paused batch did not start its next run',
  'team-task-drops.test.tsx': 'a delay before asserting a drop by a viewer uploaded nothing',
  'team-task-accounts.test.tsx':
    'a delay before asserting a late server copy did not overwrite typing',
  'team-indexing-refresh.test.tsx': 'a delay before asserting a listing did not poll on its own',
  'studio.test.tsx':
    'two saves a few milliseconds apart for the newest-first order, and a delay before asserting that opening the studio asked the app for nothing',
  'inserts-state.test.tsx':
    'the save waits for the last change, so the delay is the assertion: nothing written before it, or by a drag, or by a tab left behind',
  'montage-player.test.ts': 'a zero-delay macrotask yield for the players’ own promises',
  'reinsert-render.test.ts':
    'an encoder that has not taken the last picture: the settle proves the reader is left unread meanwhile',
  'compressor-over-link.test.tsx':
    'a zero-delay macrotask yield: the refused request settles before Soty is said to be back',
  'over-link.test.ts': 'fake-clock work that outlasts the wait before it fails, every time',
  'reinsert-finding.test.tsx':
    'a zero-delay macrotask yield before asserting that a break did not end the search',
  'stitcher-page.test.tsx':
    'a zero-delay macrotask yield: the refused drop settles before Soty is said to be back',
  'transcription-page.test.tsx':
    'a zero-delay macrotask yield: the refused upload settles before Soty is said to be back',
  'team-explorer-search.test.tsx':
    'a delay before asserting one letter started no search, and typing at a person’s pace',
  'transcription-media.manual.test.ts': 'a manual test that drives a real recording',
  'release-runner-resource-integration.test.ts':
    'a delay before asserting an unadmitted gate has not run — absence cannot be polled for',
  'team-accounts-order.test.tsx':
    'a delay before asserting no late focus reveal ran the list away from where it was let go',
  'launch-creative-images.test.ts':
    'a zero-delay macrotask yield before asserting how many publishes the bounded pool admitted',
  'native-app-update-late-handshake.test.ts':
    'a delay before asserting a host that has not answered yet was offered no startup check',
  'agent-r2-transfer.test.ts':
    'a stub R2 part upload that has to take time for the parts in flight to be counted',
  'space-upload-client.test.ts':
    'a stub part upload that has to take time for the parts in flight to be counted',
  'background-automatic-ui.test.tsx':
    'a delay before asserting a notice left to another tab, or to an update, repaired nothing',
  'drive-space-moved-banner.test.tsx':
    'a zero-delay yield before asserting a failed read drew no banner — absence cannot be polled for',
  'delete-window-failed.test.tsx':
    'a delay before asserting the page did not reload over a closed window — absence cannot be polled for',
  'poster-frames-r2-drain.test.tsx':
    'a delay before asserting a hidden tab claimed no further poster frame',
  'storage-meter-panel.test.tsx': 'a delay before asserting a Drive space read no storage summary',
  'release-runner-flow-early.test.ts':
    'a fake early lane and a fake step that take time — their overlap, and the stop at a step boundary, are the assertions',
  'release-runner-windows-early.test.ts':
    'a stub packaging tool that takes time between the sub-steps it announces',
  'workspace-shell.test.tsx':
    'a wait past the 1.2 s a section gets to fill, before asserting the wait mark is still on the pressed tab — staying cannot be polled for',
  'whats-new.test.tsx':
    'two looks of the news before asserting the screen did not open by itself — absence cannot be polled for',
  'space-folder-screen.test.tsx':
    'a pause before asserting that nothing on the page speaks of the folder — absence cannot be polled for',
  'space-folder-sign-out.test.tsx':
    'a pause before asserting that no question was asked, or that the page did not leave — absence cannot be polled for',
  'landing-editor-carry-web.test.tsx':
    'a pause before asserting that no frame was opened under a hand, a menu or a picker — absence cannot be polled for',
  'team-inserts-studio.test.tsx':
    'a pause past the delay a changed recipe is read after, before asserting that the same version of a folder was not read again — absence cannot be polled for'
};

/**
 * Seven near-identical polling helpers accumulated across this suite before
 * `support/wait.ts` existed, each with its own deadline and its own unhelpful
 * "Timed out" message. They are gone. This keeps them gone: the failure a
 * developer sees here is cheaper than the one they would otherwise get at 2am
 * from a CI log that says only that something, somewhere, did not happen.
 */
describe('the suite has one way to wait', () => {
  it('defines no polling helper outside support/wait.ts', () => {
    const offenders = testFiles().filter(name =>
      /(?:async )?function (?:until|waitFor|waitUntil)\s*\(/u.test(read(name))
    );

    expect(offenders, 'import { waitFor } from ./support/wait.js instead').toEqual([]);
  });

  it('sleeps only where the delay is the thing being tested', () => {
    const offenders = testFiles().filter(
      name => /setTimeout\(resolve/u.test(read(name)) && !(name in SLEEP_IS_THE_POINT)
    );

    expect(
      offenders,
      'poll with waitFor, or add the file to SLEEP_IS_THE_POINT with the reason'
    ).toEqual([]);
  });

  it('keeps the allowlist honest about what is still in the tree', () => {
    // An entry that no longer describes anything is a claim nobody checked.
    const stale = Object.keys(SLEEP_IS_THE_POINT).filter(
      name => !testFiles().includes(name) || !/setTimeout\(resolve/u.test(read(name))
    );

    expect(stale, 'these files no longer sleep — drop them from the allowlist').toEqual([]);
  });
});

/**
 * `rm(recursive, force)` is not atomic. It walks the tree, and anything still
 * writing into that tree — a worker asked to stop but still flushing, a child
 * process mid-exit — fails the walk with ENOTEMPTY on a directory that was
 * empty a moment before. It passes alone and fails in the full suite, which is
 * the shape of flake that gets rerun rather than read.
 *
 * `removeTemporaryDirectory` is the same call with Node's retry loop turned on.
 * Fifty-two files now use it; this is what stops the fifty-third from not.
 */
describe('the suite has one way to clean up', () => {
  it('removes temporary directories through the retrying helper', () => {
    const offenders = testFiles().filter(name => /\brm\([^)]*recursive:\s*true/u.test(read(name)));

    expect(offenders, 'use removeTemporaryDirectory from ./support/temp-dir.js').toEqual([]);
  });
});
