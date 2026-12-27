// @vitest-environment jsdom
import React from 'react';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { LandingPreviewState } from '../packages/shared/src/types.js';

const api = vi.hoisted(() => ({
  request: vi.fn(),
  activate: vi.fn(),
  cancel: vi.fn(),
  clearCache: vi.fn(),
  open: vi.fn(),
  openExtracted: vi.fn(),
  refresh: vi.fn(),
  reveal: vi.fn(),
  removeCatalog: vi.fn(),
  resolveDrop: vi.fn(),
  select: vi.fn(),
  settings: vi.fn()
}));

vi.mock('../apps/web/src/api/client.js', () => ({
  request: api.request,
  landingGalleryActivate: api.activate,
  landingGalleryCancel: api.cancel,
  landingGalleryClearCache: api.clearCache,
  toolEventUrl: () => 'http://127.0.0.1/events',
  landingGalleryImageUrl: (id: string, revision: number | null, segment = 0) =>
    `http://127.0.0.1/preview/${id}?v=${revision ?? 0}&segment=${segment}`,
  landingGalleryOpen: api.open,
  landingGalleryOpenExtracted: api.openExtracted,
  landingGalleryRefresh: api.refresh,
  landingGalleryRemoveCatalog: api.removeCatalog,
  landingGalleryResolveDrop: api.resolveDrop,
  landingGalleryReveal: api.reveal,
  landingGallerySelect: api.select,
  landingGallerySettings: api.settings
}));

vi.mock('../apps/web/src/analytics/service.js', () => ({
  analytics: { track: vi.fn(), setLocale: vi.fn() }
}));

import LandingPreviewPage from '../apps/web/src/landing-preview/LandingPreviewPage.js';

const galleryState: LandingPreviewState = {
  catalogs: [
    {
      id: 'catalog-1',
      name: 'Affiliate landings',
      landingCount: 2,
      lastOpenedAt: 1,
      sourceAvailable: true
    }
  ],
  activeCatalogId: 'catalog-1',
  activeCatalogName: 'Affiliate landings',
  landings: [
    {
      id: 'landing-a',
      name: 'Acme',
      relativePath: 'clients/acme',
      sourceKind: 'folder',
      sourceRelativePath: 'clients/acme',
      archiveRoot: null,
      extractedAvailable: false,
      status: 'ready',
      stale: false,
      previewAvailable: true,
      previewWidth: 1440,
      previewHeight: 2200,
      renderedAt: 10,
      blockedExternalRequests: 0,
      warning: null,
      error: null
    },
    {
      id: 'landing-b',
      name: 'Summer offer',
      relativePath: 'offers.zip/bundle/summer',
      sourceKind: 'zip',
      sourceRelativePath: 'offers.zip',
      archiveRoot: 'bundle/summer',
      extractedAvailable: true,
      status: 'ready',
      stale: false,
      previewAvailable: true,
      previewWidth: 1440,
      previewHeight: 1800,
      previewSegments: 3,
      renderedAt: 20,
      blockedExternalRequests: 0,
      warning: null,
      error: null
    }
  ],
  running: false,
  progress: { phase: 'completed', completed: 2, total: 2, currentLandingId: null },
  renderer: { available: true, error: null },
  settings: { device: 'desktop', colorScheme: 'light' },
  warnings: [],
  error: null,
  updatedAt: 20
};

class EventSourceStub {
  onmessage: ((event: MessageEvent) => void) | null = null;
  close() {}
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  localStorage.setItem('language', 'en');
  vi.stubGlobal('EventSource', EventSourceStub);
  api.request.mockResolvedValue(galleryState);
  for (const action of [
    api.activate,
    api.cancel,
    api.clearCache,
    api.open,
    api.openExtracted,
    api.refresh,
    api.removeCatalog,
    api.reveal,
    api.select,
    api.settings
  ]) {
    action.mockResolvedValue(galleryState);
  }
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('landing preview viewer', () => {
  it('renders the folder tree and switches screenshots with navigation controls', async () => {
    render(<LandingPreviewPage />);

    expect(await screen.findByRole('img', { name: 'Acme' })).toBeTruthy();
    expect(api.activate).toHaveBeenCalledWith('catalog-1');
    expect(screen.getByRole('treeitem', { name: /clients/iu })).toBeTruthy();
    expect(screen.getByRole('treeitem', { name: /offers\.zip/iu })).toBeTruthy();

    await userEvent.click(screen.getAllByRole('button', { name: 'Next landing' })[0]);
    expect(await screen.findByRole('img', { name: 'Summer offer' })).toBeTruthy();
    expect(document.querySelectorAll('.lv-stage-stack img')).toHaveLength(3);
    // The rarer file actions live in the "more" menu; for a ZIP the extracted copy is openable.
    await userEvent.click(screen.getByRole('button', { name: 'More actions' }));
    const extracted = screen.getByRole('menuitem', { name: 'Open extracted copy' });
    expect(extracted.getAttribute('aria-disabled')).not.toBe('true');
    await userEvent.click(extracted);
    expect(api.openExtracted).toHaveBeenCalledWith('landing-b');
  });

  it('keeps zoom and fit preferences while switching landings and reopening the viewer', async () => {
    const first = render(<LandingPreviewPage />);
    expect(await screen.findByRole('img', { name: 'Acme' })).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Actual size' }));
    await userEvent.click(screen.getByRole('button', { name: 'Zoom out' }));
    expect(screen.getByText('90%')).toBeTruthy();
    await userEvent.click(screen.getAllByRole('button', { name: 'Next landing' })[0]);
    expect(await screen.findByRole('img', { name: 'Summer offer' })).toBeTruthy();
    expect(screen.getByText('90%')).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Fit page' }));
    await userEvent.click(screen.getAllByRole('button', { name: 'Previous landing' })[0]);
    expect(screen.getByRole('button', { name: 'Fit page' }).getAttribute('aria-pressed')).toBe(
      'true'
    );

    first.unmount();
    render(<LandingPreviewPage />);
    expect(await screen.findByRole('img', { name: 'Acme' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Fit page' }).getAttribute('aria-pressed')).toBe(
      'true'
    );
  });

  it('opens the preview settings menu and switches the render theme', async () => {
    render(<LandingPreviewPage />);
    expect(await screen.findByRole('img', { name: 'Acme' })).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Preview settings' }));
    const menu = screen.getByRole('menu', { name: 'Preview settings' });
    expect(menu).toBeTruthy();
    const light = screen.getByRole('menuitemradio', { name: 'Light' });
    expect(light.getAttribute('aria-checked')).toBe('true');
    const dark = screen.getByRole('menuitemradio', { name: 'Dark' });
    // The entry shows what it would switch to, not what is on.
    expect(dark.querySelector('svg.lucide-moon')).toBeTruthy();
    await userEvent.click(dark);
    expect(api.settings).toHaveBeenCalledWith({ colorScheme: 'dark' });
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('labels icon controls with instant custom hints instead of native titles', async () => {
    render(<LandingPreviewPage />);
    expect(await screen.findByRole('img', { name: 'Acme' })).toBeTruthy();

    // The strip of tools above is the way out: the bar has no arrow of its own.
    const sidebar = screen.getByRole('button', { name: 'Show or hide folder tree' });
    expect(document.querySelector('.lv-toolbar button, .lv-toolbar a')).toBe(sidebar);
    expect(sidebar.getAttribute('title')).toBe('');

    const actualSize = screen.getByRole('button', { name: 'Actual size' });
    expect(actualSize.getAttribute('data-tooltip')).toBe('Actual size');

    const css = readFileSync('apps/web/src/styles/landing-viewer.css', 'utf8');
    // The hint carries no delay: it is there the moment the pointer arrives.
    expect(css).toMatch(/\.lv-tip::after\s*{[\s\S]*?transition:[^;]*;/);
    expect(css).not.toMatch(/\.lv-tip::after\s*{[\s\S]*?transition:[^;]*\b1s\b/);
    expect(css).toContain('.lv-tip:hover:not(:focus)::after');
    expect(css).toContain('.lv-tip:active::after');
  });

  it('opens a landing at its beginning and brings the grid back where it was left', async () => {
    render(<LandingPreviewPage />);
    expect(await screen.findByRole('img', { name: 'Acme' })).toBeTruthy();
    const canvas = document.querySelector<HTMLElement>('.lv-canvas')!;

    await userEvent.click(screen.getByRole('button', { name: 'Grid' }));
    canvas.scrollTop = 640;
    fireEvent.scroll(canvas);
    await userEvent.click(document.querySelectorAll('.lv-tile')[1]);
    expect(canvas.scrollTop).toBe(0);
    expect(await screen.findByRole('img', { name: 'Summer offer' })).toBeTruthy();

    // Reading the page is not a place in the grid.
    canvas.scrollTop = 900;
    fireEvent.scroll(canvas);
    await userEvent.click(screen.getByRole('button', { name: 'Grid' }));
    expect(canvas.scrollTop).toBe(640);
    // The tiles have their height before their pictures, or that place would not exist yet.
    const css = readFileSync('apps/web/src/styles/landing-viewer.css', 'utf8');
    expect(css).toMatch(/\.ui-button\.lv-tile \{[^}]*grid-template-columns: minmax\(0, 1fr\)/);
    expect(css).toMatch(/\.ui-button\.lv-tile \{[^}]*\swidth: 100%/);
  });

  it('keeps the page on the stage until the next one can be painted, then crossfades', async () => {
    const waiting: Array<{ src: string; show: () => void }> = [];
    vi.stubGlobal(
      'Image',
      class {
        src = '';
        decode() {
          return new Promise<void>(show => waiting.push({ src: this.src, show }));
        }
      }
    );
    // A browser: pages leave when their animation says so.
    const animated = Object.assign(HTMLElement.prototype, { getAnimations: () => [] });
    try {
      render(<LandingPreviewPage />);
      // Before the first picture the stage is a dark place, not a white sheet.
      await vi.waitFor(() => expect(waiting).toHaveLength(1));
      expect(document.querySelector('.lv-page > .lv-stage.is-skeleton')).toBeTruthy();
      await act(async () => waiting[0].show());
      expect(screen.getByRole('img', { name: 'Acme' })).toBeTruthy();

      const canvas = document.querySelector<HTMLElement>('.lv-canvas')!;
      canvas.scrollTop = 300;
      await userEvent.click(screen.getAllByRole('button', { name: 'Next landing' })[0]);
      await vi.waitFor(() => expect(waiting).toHaveLength(2));
      expect(waiting[1].src).toContain('landing-b');
      expect(screen.getByRole('img', { name: 'Acme' })).toBeTruthy();
      expect(screen.queryByRole('img', { name: 'Summer offer' })).toBeNull();
      expect(canvas.scrollTop).toBe(300);

      await act(async () => waiting[1].show());
      expect(screen.getByRole('img', { name: 'Summer offer' })).toBeTruthy();
      expect(canvas.scrollTop).toBe(0);
      // The old page is still under the new one, and stands where it was being read.
      const old = [...document.querySelectorAll<HTMLElement>('.lv-page.is-leaving')].at(-1)!;
      expect(old.querySelector('img')?.src).toContain('landing-a');
      expect(old.style.transform).toBe('translate(0px, -300px)');
      expect(old.getAttribute('aria-hidden')).toBe('true');

      for (const page of document.querySelectorAll('.lv-page.is-leaving')) {
        // jsdom has no AnimationEvent, and React then listens under the prefixed name.
        for (const type of ['animationend', 'webkitAnimationEnd']) {
          fireEvent(
            page,
            Object.assign(new Event(type, { bubbles: true }), { animationName: 'ui-fade-out' })
          );
        }
      }
      expect(document.querySelectorAll('.lv-page')).toHaveLength(1);
      expect(screen.getByRole('img', { name: 'Summer offer' })).toBeTruthy();
    } finally {
      delete (animated as { getAnimations?: unknown }).getAnimations;
    }
  });
});
