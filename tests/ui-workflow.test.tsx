import { describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { jobConfigurationKey } from '../packages/shared/src/types.js';
import { droppedFilePaths, droppedFiles, DropZone } from '../apps/web/src/components/DropZone';
import { JobRow } from '../apps/web/src/components/JobRow';
import { SettingsPanel } from '../apps/web/src/components/SettingsPanel';
import {
  HelpTip as Tooltip,
  tooltipInteraction,
  type TooltipInteractionState
} from '../apps/web/src/components/ui/HelpTip';
import { isSupportedVideoPath } from '../apps/agent/src/queue/queue.js';
import {
  batchMetrics,
  compressBlock,
  embeddingHasSource,
  elapsedMilliseconds,
  isValidIntegerInput,
  newestJobsFirst,
  readySelectedIds,
  removableSelectedIds,
  startableSelectedIds,
  timerState,
  toggleSelection
} from '../apps/web/src/queue-ui';
import { translate, type Language, type Translate } from '../apps/web/src/i18n';
import { customEncoding, makeEmbedding, makeJob, optimalSettings } from './helpers.js';

/**
 * One picto, as the browser sees it (021).
 *
 * These used to assert a literal run of attributes — `aria-label="…"
 * aria-checked="true" role="radio"` — which reads the order React happened to
 * print them in rather than what the control says. The picto group is a shared
 * component now and prints them in its own order; the question the test is
 * asking has not changed.
 */
function picto(markup: string, name: string, checked: boolean, disabled = false): boolean {
  const tags = markup.match(/<button[^>]*>/g) ?? [];
  return tags.some(
    tag =>
      tag.includes(`aria-label="${name}"`) &&
      tag.includes(`aria-checked="${String(checked)}"`) &&
      (!disabled || tag.includes('disabled=""'))
  );
}

const translator =
  (language: Language): Translate =>
  (key, values) =>
    translate(language, key, values);

describe('compression settings UI', () => {
  it('shows the Optimal preset details directly below the control', () => {
    const markup = renderToStaticMarkup(
      <SettingsPanel
        settings={optimalSettings}
        disabled={false}
        updateSettings={() => {}}
        chooseOutputFolder={() => {}}
        t={translator('en')}
      />
    );
    expect(markup).toContain('settings-primary-row');
    // The mode is a pair of pictos, so the chosen one is spelled out under
    // them with the preset's numbers; the same numbers are the row's tip.
    expect(markup).toMatch(
      /<span class="optimal-summary" title="Original FPS · original resolution · CRF 26">Optimal · Original FPS · original resolution · CRF 26<\/span>/
    );
    expect(picto(markup, 'Optimal', true)).toBe(true);
    // Custom settings stay mounted for smooth expand/collapse, but they are
    // hidden from assistive tech and their controls are disabled.
    expect(markup).toMatch(
      /<div class="ui-collapse" aria-hidden="true" inert=""><div class="ui-collapse-body"><div class="custom-settings">/
    );
    expect(picto(markup, '30 FPS', false, true)).toBe(true);
    expect(picto(markup, '720p', false, true)).toBe(true);
  });

  it('shows consistent custom FPS, resolution and mutually exclusive rate controls', () => {
    const settings = {
      ...optimalSettings,
      mode: 'custom' as const,
      frameRate: 25,
      resolutionLimit: 720,
      // Off the preset, so the rate row opens on the CRF gem with its slider
      // rather than on the Optimal picto.
      crf: 23
    };
    const crfMarkup = renderToStaticMarkup(
      <SettingsPanel
        settings={settings}
        disabled={false}
        updateSettings={() => {}}
        chooseOutputFolder={() => {}}
        t={translator('en')}
      />
    );
    // 25 is not one of the row's pictos, so FPS opens on the custom field with
    // the value in it; 720 is a picto, so resolution selects that one. (The
    // preset list once said 25 was a picto while the row drew none for it, and
    // a saved 25 fps showed nothing selected and no field to change it in.)
    expect(crfMarkup).toMatch(
      /aria-label="Custom FPS"[^>]*value="25"|value="25"[^>]*aria-label="Custom FPS"/
    );
    expect(picto(crfMarkup, 'Custom', true)).toBe(true);
    expect(picto(crfMarkup, '30 FPS', true)).toBe(false);
    expect(crfMarkup).toContain('<span class="optimal-summary">25 FPS</span>');
    expect(picto(crfMarkup, '720p', true)).toBe(true);
    expect(crfMarkup).toContain('<span class="optimal-summary">720p</span>');
    // CRF and bitrate are mutually exclusive: the slider is live and the
    // bitrate field is not rendered at all.
    expect(crfMarkup).toContain('type="range"');
    expect(crfMarkup).not.toMatch(/type="range"[^>]*disabled=""/);
    expect(crfMarkup).toContain('<span class="optimal-summary">CRF 23</span>');
    expect(crfMarkup).not.toContain('aria-label="Video bitrate"');

    const bitrateMarkup = renderToStaticMarkup(
      <SettingsPanel
        settings={{ ...settings, rateControl: 'bitrate', videoBitrateKbps: 3200 }}
        disabled={false}
        updateSettings={() => {}}
        chooseOutputFolder={() => {}}
        t={translator('en')}
      />
    );
    expect(bitrateMarkup).toContain('aria-label="Video bitrate"');
    expect(bitrateMarkup).not.toContain('disabled="" aria-label="Video bitrate"');
    expect(bitrateMarkup).toContain('<span class="optimal-summary">3200 kbps</span>');
    expect(bitrateMarkup).not.toContain('type="range"');
  });

  it('renders both languages from the same settings object without changing values', () => {
    const settings = {
      ...optimalSettings,
      mode: 'custom' as const,
      frameRate: 25,
      resolutionLimit: 720
    };
    const render = (language: Language) =>
      renderToStaticMarkup(
        <SettingsPanel
          settings={settings}
          disabled={false}
          updateSettings={() => {}}
          chooseOutputFolder={() => {}}
          t={translator(language)}
        />
      );
    expect(render('en')).toContain('25 FPS');
    expect(render('uk')).toContain('25 FPS');
    expect(settings).toMatchObject({ frameRate: 25, resolutionLimit: 720 });
  });

  it('validates custom values instead of accepting empty, zero, negative or out-of-range input', () => {
    expect(isValidIntegerInput('24', 1, 240)).toBe(true);
    expect(isValidIntegerInput('', 1, 240)).toBe(false);
    expect(isValidIntegerInput('0', 1, 240)).toBe(false);
    expect(isValidIntegerInput('-1', 1, 240)).toBe(false);
    expect(isValidIntegerInput('24.5', 1, 240)).toBe(false);
    expect(isValidIntegerInput('100001', 100, 100000)).toBe(false);
  });
});

describe('drop zone and list selection', () => {
  it('shows newly added jobs at the top without changing the queue order', () => {
    const jobs = [makeJob('first'), makeJob('latest')];

    expect(newestJobsFirst(jobs).map(job => job.id)).toEqual(['latest', 'first']);
    expect(jobs.map(job => job.id)).toEqual(['first', 'latest']);
  });

  it('accepts one or many dropped File-like values in order', () => {
    const one = { name: 'one.mp4' } as File;
    const two = { name: 'two.mov' } as File;
    expect(droppedFiles({ 0: one, length: 1 })).toEqual([one]);
    expect(droppedFiles({ 0: one, 1: two, length: 2 })).toEqual([one, two]);
    expect(isSupportedVideoPath(one.name)).toBe(true);
    expect(isSupportedVideoPath('notes.txt')).toBe(false);
  });

  it('retains local Finder paths from a file URI drop', () => {
    const data = {
      getData: () =>
        'file:///Users/daynero/Downloads/HR17%2Be_compressed.mp4\nhttps://example.com/video.mp4'
    } as unknown as DataTransfer;
    expect(droppedFilePaths(data)).toEqual(['/Users/daynero/Downloads/HR17+e_compressed.mp4']);
  });

  it('converts a Windows file URI into a drive path without the URL leading slash', () => {
    const data = {
      getData: () => 'file:///C:/Users/Ada/My%20Videos/clip.mp4'
    } as unknown as DataTransfer;
    expect(droppedFilePaths(data)).toEqual(['C:/Users/Ada/My Videos/clip.mp4']);
  });

  it('falls back to uploaded files when the browser blocks URI access', () => {
    const data = {
      getData: () => {
        throw new DOMException('Blocked');
      }
    } as unknown as DataTransfer;
    expect(droppedFilePaths(data)).toEqual([]);
  });

  it('renders a keyboard-focusable multiple-file drop target', () => {
    const markup = renderToStaticMarkup(
      <DropZone
        tool="compressor"
        disabled={false}
        importing={false}
        chooseFiles={() => {}}
        addDroppedFiles={() => {}}
        t={translator('uk')}
      />
    );
    expect(markup).toContain('role="button"');
    expect(markup).toContain('tabindex="0"');
    expect(markup).toContain('Перетягніть відео сюди');
  });

  it('supports select all, clear selection, per-file checkbox and Shift range selection', () => {
    const ids = ['one', 'two', 'three', 'four'];
    const all = new Set(ids);
    expect([...all]).toEqual(ids);
    expect(new Set()).toEqual(new Set());
    const update = toggleSelection(new Set(['one']), 'three', true, ids, 0, true);
    expect([...update.selected]).toEqual(['one', 'two', 'three']);
    const jobs = [makeJob('one'), makeJob('two', 'processing'), makeJob('three', 'completed')];
    expect(readySelectedIds(jobs, all)).toEqual(['one']);
    expect(startableSelectedIds(jobs, all)).toEqual(['one', 'three']);
    expect(removableSelectedIds(jobs, all)).toEqual(['one', 'three']);
  });
});

describe('why the compress action is unavailable', () => {
  const ready = {
    running: false,
    embeddingEnabled: false,
    embeddingHasImages: false,
    embeddingFormValid: true,
    selectedCount: 1,
    startableCount: 1
  };

  it('reports nothing blocking a ready selection', () => {
    expect(compressBlock(ready)).toBeNull();
  });

  it('names every blocking reason so the button never greys out silently', () => {
    expect(compressBlock({ ...ready, running: true })).toBe('running');
    expect(compressBlock({ ...ready, embeddingEnabled: true })).toBe('embedding-needs-image');
    expect(compressBlock({ ...ready, embeddingFormValid: false })).toBe('invalid-image-duration');
    expect(compressBlock({ ...ready, selectedCount: 0, startableCount: 0 })).toBe(
      'nothing-selected'
    );
    expect(compressBlock({ ...ready, startableCount: 0 })).toBe('nothing-startable');
  });

  it('does not block when image embedding is configured with images', () => {
    expect(
      compressBlock({ ...ready, embeddingEnabled: true, embeddingHasImages: true })
    ).toBeNull();
  });
});

describe('estimates, results, timers and batch progress', () => {
  it('shows a blocked media engine as an error that can be removed, not endless analysis', () => {
    const blocked = makeJob('blocked-runtime', 'analyzing', {
      error: 'MEDIA_TOOLS_UNAVAILABLE_JOB'
    });
    const markup = renderToStaticMarkup(
      <JobRow
        job={blocked}
        selected={false}
        disabled={false}
        compressionRunning={false}
        language="en"
        onSelected={() => {}}
        action={() => {}}
        t={translator('en')}
      />
    );

    expect(markup).toContain('Error');
    expect(markup).toContain('A media tool is unavailable right now.');
    expect(markup).toContain('Remove');
    expect(markup).not.toContain('Analyzing');
  });

  it('keeps estimate and actual result visually and semantically distinct', () => {
    const estimated = makeJob('estimated', 'ready', {
      encoding: { ...customEncoding },
      estimateStatus: 'estimated',
      estimatedOutputBytes: 6000,
      estimatedSavingPercent: 40,
      estimateKey: jobConfigurationKey(customEncoding, null)
    });
    const estimateMarkup = renderToStaticMarkup(
      <JobRow
        job={estimated}
        selected={false}
        disabled={false}
        compressionRunning={false}
        language="en"
        onSelected={() => {}}
        action={() => {}}
        t={translator('en')}
      />
    );
    expect(estimateMarkup).toContain('Expected result');
    expect(estimateMarkup).toContain('≈');
    expect(estimateMarkup).not.toContain('Ready file');

    const completed = makeJob('completed', 'completed', {
      finalSize: 5000,
      finalWidth: 1920,
      finalHeight: 1080,
      finalFrameRate: 29.97,
      finalBitrate: 2_000_000,
      finalDurationSeconds: 10,
      finalCodec: 'h264',
      startedAt: 1000,
      finishedAt: 6000
    });
    const resultMarkup = renderToStaticMarkup(
      <JobRow
        job={completed}
        selected={false}
        disabled={false}
        compressionRunning={false}
        language="en"
        onSelected={() => {}}
        action={() => {}}
        t={translator('en')}
      />
    );
    expect(resultMarkup).toContain('Ready file');
    expect(resultMarkup).toContain('Repeat');
    expect(resultMarkup).toContain('Completed in 00:00:05');
    expect(resultMarkup).not.toContain('Expected result');
  });

  it('shows the body FPS rather than a sparse held end-card average', () => {
    const completed = makeJob('held-screen', 'completed', {
      encoding: { ...customEncoding, frameRate: 24 },
      finalSize: 5000,
      finalWidth: 1920,
      finalHeight: 1080,
      finalFrameRate: 1.5,
      finalBitrate: 2_000_000,
      finalDurationSeconds: 60,
      finalCodec: 'h264',
      imageEmbedding: makeEmbedding({
        endImage: {
          id: '11111111-1111-4111-8111-111111111111',
          fileName: 'end.png',
          width: 1920,
          height: 1080,
          size: 100,
          mimeType: 'image/png',
          extension: '.png'
        },
        finalDurationSeconds: 60
      })
    });
    const markup = renderToStaticMarkup(
      <JobRow
        job={completed}
        selected={false}
        disabled={false}
        compressionRunning={false}
        language="en"
        onSelected={() => {}}
        action={() => {}}
        t={translator('en')}
      />
    );

    expect(markup).toContain('24 FPS');
    expect(markup).not.toContain('1.5 FPS');
  });

  it('calculates timers from timestamps and freezes completed/error durations', () => {
    const running = makeJob('run', 'processing', { startedAt: 1000 });
    expect(elapsedMilliseconds(running, 86_401_000)).toBe(86_400_000);
    expect(timerState(running)).toBe('running');
    const completed = { ...running, status: 'completed' as const, finishedAt: 11_000 };
    expect(elapsedMilliseconds(completed, 999_999)).toBe(10_000);
    expect(timerState(completed)).toBe('completed');
    const failed = { ...running, status: 'failed' as const, finishedAt: 7000 };
    expect(elapsedMilliseconds(failed, 999_999)).toBe(6000);
    expect(timerState(failed)).toBe('failed');
  });

  it('counts overall progress only for the launched batch', () => {
    const batch = { id: 'batch', jobIds: ['one', 'two'], startedAt: 0, finishedAt: null };
    const jobs = [
      makeJob('one', 'completed', { progress: 100, batchId: 'batch' }),
      makeJob('two', 'processing', { progress: 50, batchId: 'batch' }),
      makeJob('not-started', 'ready', { progress: 0 })
    ];
    expect(batchMetrics(jobs, batch)).toMatchObject({
      total: 2,
      completed: 1,
      processing: 1,
      progress: 75
    });
  });
});

describe('tooltip accessibility and responsive layout', () => {
  it('supports hover, focus, click/tap, Escape and outside-click state transitions', () => {
    const empty: TooltipInteractionState = { hovered: false, focused: false, pinned: false };
    expect(tooltipInteraction(empty, 'hover-in').hovered).toBe(true);
    expect(tooltipInteraction(empty, 'focus').focused).toBe(true);
    expect(tooltipInteraction(empty, 'toggle').pinned).toBe(true);
    expect(tooltipInteraction({ hovered: true, focused: true, pinned: true }, 'escape')).toEqual(
      empty
    );
    expect(tooltipInteraction({ hovered: true, focused: true, pinned: true }, 'outside')).toEqual(
      empty
    );
  });

  it('exposes a labeled tooltip button with expanded state', () => {
    const markup = renderToStaticMarkup(<Tooltip label="Frame-rate help">Short help</Tooltip>);
    expect(markup).toContain('aria-label="Frame-rate help"');
    expect(markup).toContain('aria-expanded="false"');
  });

  it('contains narrow-screen stacking rules and avoids forced horizontal layout', async () => {
    const css = await readFile(new URL('../apps/web/src/styles.css', import.meta.url), 'utf8');
    expect(css).toContain('@media (max-width: 768px)');
    expect(css).toContain('grid-template-columns: minmax(0, 1fr)');
    expect(css).not.toContain('overflow-x: scroll');
    // The row every queue tool renders: under 1024 px its result and actions go below the name.
    const row = await readFile(
      new URL('../apps/web/src/styles/tool-bench.css', import.meta.url),
      'utf8'
    );
    expect(row).toMatch(
      /@media \(max-width: 1024px\) \{\s*\.file-row \{\s*grid-template-columns: 18px minmax\(0, 1fr\);/
    );
    expect(row).not.toContain('overflow-x: scroll');
  });
});

describe('embeddingHasSource (086)', () => {
  it('accepts a video end without any picture, but not an empty image setup', () => {
    const none = { startImages: [], endImages: [] };
    expect(embeddingHasSource(none)).toBe(false);
    expect(embeddingHasSource({ ...none, endEnabled: true, endKind: 'image' })).toBe(false);
    expect(embeddingHasSource({ ...none, endEnabled: true, endKind: 'video' })).toBe(true);
    expect(embeddingHasSource({ ...none, endEnabled: false, endKind: 'video' })).toBe(false);
    expect(embeddingHasSource({ startImages: [{}], endImages: [] })).toBe(true);
  });
});
