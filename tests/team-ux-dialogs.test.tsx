// @vitest-environment jsdom
import React from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../apps/web/src/components/toast';
import { TeamTextEditor } from '../apps/web/src/team/catalog/TeamTextEditor';
import { FolderPicker } from '../apps/web/src/team/catalog/FolderPicker';
import type { CatalogMaterialItem } from '@video-compressor/shared';

/**
 * US6 — one dialog behaviour everywhere.
 *
 * Seven team surfaces used to be hand-rolled `position: fixed` blocks with no
 * portal, focus trap, Escape or backdrop, on a z-index band *below* the real
 * dialogs — so they stacked into dead layers and a preview could render
 * underneath a modal (finding C1). They are all `Modal` children now, and these
 * assertions are what keeps the next one from being hand-rolled again.
 */

const TEAM_ID = '20000000-0000-4000-8000-000000000001';
const css = readFileSync(resolve('apps/web/src/styles.css'), 'utf8');
/* The layer ladder moved to the token layer with every other value (021); the
   rules that name its rungs still live in the screen stylesheet. */
const tokens = readFileSync(resolve('apps/web/src/styles/tokens.css'), 'utf8');

afterEach(() => {
  vi.restoreAllMocks();
});

function material(): CatalogMaterialItem {
  return {
    id: 'material-1',
    teamId: TEAM_ID,
    name: 'copy.txt',
    kind: 'file',
    category: 'transcript',
    mimeType: 'text/plain',
    fileExtension: 'txt',
    classificationVersion: 1,
    classificationSource: 'mime',
    sizeBytes: 12,
    modifiedAt: null,
    geo: null,
    language: null,
    offer: null,
    tags: [],
    transcriptIngestState: 'full',
    transcriptTruncated: false,
    previewState: 'ready',
    lineage: { hasSource: false, hasDerivatives: false, isVersion: false }
  };
}

/** Lets the dialog's opening focus frame run before the test interacts. */
async function opened() {
  await act(async () => {
    await new Promise(resolve => requestAnimationFrame(() => resolve(null)));
  });
}

describe('every team dialog behaves like a dialog', () => {
  it('closes an untouched editor on Escape', async () => {
    const onClose = vi.fn();
    render(
      <ToastProvider>
        <TeamTextEditor
          material={material()}
          initialText="hello"
          expectedDriveVersion="7"
          onSave={vi.fn()}
          onReload={vi.fn()}
          onCreateVersion={vi.fn()}
          onClose={onClose}
        />
      </ToastProvider>
    );
    await opened();

    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('asks before throwing away edits, rather than closing on the keypress', async () => {
    const onClose = vi.fn();
    render(
      <ToastProvider>
        <TeamTextEditor
          material={material()}
          initialText="hello"
          expectedDriveVersion="7"
          onSave={vi.fn()}
          onReload={vi.fn()}
          onCreateVersion={vi.fn()}
          onClose={onClose}
        />
      </ToastProvider>
    );
    await opened();
    await userEvent.type(screen.getByRole('textbox', { name: 'Text file contents' }), '!');

    await userEvent.keyboard('{Escape}');
    expect(onClose).not.toHaveBeenCalled();
    expect(await screen.findByText('Discard your edits?')).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Discard edits' }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('renders through a portal and locks the page behind it', async () => {
    const { container } = render(
      <ToastProvider>
        <FolderPicker
          teamId={TEAM_ID}
          client={{ listMaterials: vi.fn().mockResolvedValue([]) }}
          title="Move to…"
          onSelect={vi.fn()}
          onClose={vi.fn()}
        />
      </ToastProvider>
    );
    await opened();

    // Not inside the caller's tree: a hand-rolled overlay stayed in place and
    // let the page scroll behind it.
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
    expect(document.body.style.overflow).toBe('hidden');
    await waitFor(() => expect(document.body.querySelector('.modal-backdrop')).not.toBeNull());
  });

  it('marks itself modal and points at its own title', async () => {
    render(
      <ToastProvider>
        <FolderPicker
          teamId={TEAM_ID}
          client={{ listMaterials: vi.fn().mockResolvedValue([]) }}
          title="Move to…"
          onSelect={vi.fn()}
          onClose={vi.fn()}
        />
      </ToastProvider>
    );
    const dialog = await screen.findByRole('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    const labelledBy = dialog.getAttribute('aria-labelledby');
    expect(labelledBy).toBeTruthy();
    expect(document.getElementById(labelledBy!)?.textContent).toBe('Move to…');
  });

  it('lets its caller describe the folder that is open, and only once one is', async () => {
    const folder = {
      id: 'row-1',
      providerId: 'drive-1',
      name: 'Clips',
      kind: 'folder',
      teamId: TEAM_ID
    };
    render(
      <ToastProvider>
        <FolderPicker
          teamId={TEAM_ID}
          client={{
            listMaterials: vi
              .fn()
              .mockImplementation(async (_team: string, parent: string | null) =>
                parent === null ? [folder] : []
              )
          }}
          title="Choose a folder"
          selectionId="material"
          describeFolder={open => <p>{`About ${open.name} (${open.id})`}</p>}
          onSelect={vi.fn()}
          onClose={vi.fn()}
        />
      </ToastProvider>
    );
    const row = await screen.findByRole('button', { name: 'Clips' });
    expect(row.getAttribute('title')).toBe('Open folder');
    expect(screen.queryByText(/^About /u)).toBeNull();
    await userEvent.click(row);
    expect(await screen.findByText('About Clips (row-1)')).toBeTruthy();
  });
});

describe('the layer ladder', () => {
  it('names every rung instead of scattering z-index numbers', () => {
    for (const token of [
      '--layer-popover',
      '--layer-modal',
      '--layer-modal-nested',
      '--layer-fullbleed',
      '--layer-toast'
    ]) {
      expect(tokens).toContain(`${token}:`);
    }
  });

  it('has retired the ad-hoc bands the team overlays used', () => {
    // Everything outside the ladder's own documentation comment.
    const rules = css;
    expect(rules).not.toMatch(/z-index:\s*45;/);
    expect(rules).not.toMatch(/z-index:\s*80;/);
  });

  it('puts a preview above a dialog, not underneath one', () => {
    const layer = (name: string) => Number(tokens.match(new RegExp(`${name}:\\s*(\\d+)`))?.[1]);
    // The exact bug: a preview opened while a modal was up rendered below it.
    expect(layer('--layer-fullbleed')).toBeGreaterThan(layer('--layer-modal'));
    // And a toast has to stay reachable above whatever raised it.
    expect(layer('--layer-toast')).toBeGreaterThan(layer('--layer-fullbleed'));
  });

  it('puts a window opened from the preview above the preview', () => {
    // «Видалити» in the viewer's «…» asked its question underneath the viewer.
    const over = css.match(/([^{};/]+)\{\s*z-index: var\(--layer-fullbleed\);\s*\}/)?.[1]?.trim();
    expect(over).toBeTruthy();
    document.body.innerHTML = `
      <div id="under" class="ui-overlay is-nested"></div>
      <div class="team-preview-backdrop"></div>
      <div id="asks" class="ui-overlay is-nested"></div>
      <div id="catalog" class="modal-backdrop"></div>
      <div id="transcript" class="transcript-modal-backdrop"></div>`;
    const raised = [...document.querySelectorAll(over!)].map(element => element.id);
    document.body.innerHTML = '';
    expect(raised).toEqual(['asks', 'catalog', 'transcript']);
    // A popover of that window is on the page too, and must not end up behind it.
    expect(css).toMatch(
      /\.team-preview-backdrop ~ \.ui-popover \{\s*--layer-anchored: var\(--layer-tooltip\);/
    );
    const layer = (name: string) => Number(tokens.match(new RegExp(`${name}:\\s*(\\d+)`))?.[1]);
    expect(layer('--layer-tooltip')).toBeGreaterThan(layer('--layer-fullbleed'));
  });
});
