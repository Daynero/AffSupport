// @vitest-environment jsdom
import React, { Suspense, type ComponentType } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { initialLanguage, translate } from '../apps/web/src/i18n';
import {
  failedChunkUrl,
  recoverableLazy,
  setChunkImporter
} from '../apps/web/src/lib/recoverable-lazy';

vi.mock('../apps/web/src/lib/navigation-analytics', () => ({ reportChunkFailure: vi.fn() }));

/**
 * A chunk that will not load (058, FR-009). Chromium keeps a failed `import()` for the page's
 * life, so «try again» imports the same chunk under a new address; when that cannot help, the
 * reload is the one action left — never a button that does nothing.
 */

const CHUNK = `${window.location.origin}/assets/TaskSpace-abc123.js`;
const chromiumFailure = (url = CHUNK) =>
  new TypeError(`Failed to fetch dynamically imported module: ${url}`);
const label = (key: 'tryAgain' | 'reloadPage') => translate(initialLanguage(), key);

function Section() {
  return <p>section body</p>;
}
const sectionModule = { TaskSpace: Section as ComponentType<object> };

const pick = (module: typeof sectionModule) => module.TaskSpace;

function mount(Component: ComponentType<object>) {
  return render(
    <Suspense fallback={<p>loading</p>}>
      <Component />
    </Suspense>
  );
}

const importer = vi.fn<(url: string) => Promise<unknown>>();
setChunkImporter(importer);

afterEach(() => {
  cleanup();
  importer.mockReset();
});

describe('recoverableLazy', () => {
  it('names the failed chunk only when the browser says which, on this origin', () => {
    expect(failedChunkUrl(chromiumFailure())).toBe(CHUNK);
    expect(
      failedChunkUrl(new TypeError(`error loading dynamically imported module: ${CHUNK}`))
    ).toBe(CHUNK);
    expect(failedChunkUrl(new TypeError('Importing a module script failed.'))).toBeNull();
    expect(failedChunkUrl(chromiumFailure('https://elsewhere.example/assets/X.js'))).toBeNull();
    expect(failedChunkUrl(undefined)).toBeNull();
  });

  it('retries the same chunk under a new address and shows the section', async () => {
    const section = recoverableLazy(() => Promise.reject(chromiumFailure()), pick);
    importer.mockResolvedValue(sectionModule);
    mount(section.Component);

    const tryAgain = await screen.findByRole('button', { name: label('tryAgain') });
    expect(tryAgain.className).toContain('ui-color-primary');
    // Beside a retry the reload is the quieter action.
    expect(screen.getByRole('button', { name: label('reloadPage') }).className).not.toContain(
      'ui-color-primary'
    );
    fireEvent.click(screen.getByRole('button', { name: label('tryAgain') }));

    expect(await screen.findByText('section body')).toBeTruthy();
    expect(importer).toHaveBeenCalledTimes(1);
    expect(importer).toHaveBeenCalledWith(`${CHUNK}?retry=1`);
    expect(section.isLoaded()).toBe(true);
  });

  it('finds the section in a chunk of several modules, where it is under a short name', async () => {
    const section = recoverableLazy(() => Promise.reject(chromiumFailure()), pick);
    importer.mockResolvedValue({ a: { other: 1 }, r: sectionModule, t: () => null, n: null });
    mount(section.Component);
    fireEvent.click(await screen.findByRole('button', { name: label('tryAgain') }));
    expect(await screen.findByText('section body')).toBeTruthy();
  });

  it('a retry without the section, or with two of the name, offers the reload', async () => {
    for (const chunk of [{ a: { other: 1 } }, { a: sectionModule, r: { ...sectionModule } }]) {
      const section = recoverableLazy(() => Promise.reject(chromiumFailure()), pick);
      importer.mockResolvedValue(chunk);
      mount(section.Component);
      fireEvent.click(await screen.findByRole('button', { name: label('tryAgain') }));
      await vi.waitFor(() => expect(screen.getAllByRole('button')).toHaveLength(1));
      expect(screen.getByRole('button', { name: label('reloadPage') })).toBeTruthy();
      cleanup();
    }
  });

  it('adds the retry to an address that already has a query (the dev server)', async () => {
    const dev = `${window.location.origin}/src/team/tasks/TaskSpace.tsx?t=1766300000000`;
    const section = recoverableLazy(() => Promise.reject(chromiumFailure(dev)), pick);
    importer.mockResolvedValue(sectionModule);
    mount(section.Component);
    fireEvent.click(await screen.findByRole('button', { name: label('tryAgain') }));
    expect(await screen.findByText('section body')).toBeTruthy();
    expect(importer).toHaveBeenCalledWith(`${dev}&retry=1`);
  });

  it('offers only the reload when the error names no chunk', async () => {
    const section = recoverableLazy(
      () => Promise.reject(new TypeError('Importing a module script failed.')),
      pick
    );
    mount(section.Component);

    const reload = await screen.findByRole('button', { name: label('reloadPage') });
    expect(reload.className).toContain('ui-color-primary');
    expect(screen.queryByRole('button', { name: label('tryAgain') })).toBeNull();
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });

  it('offers only the reload when the retry fails too (a chunk it imports stays failed)', async () => {
    const section = recoverableLazy(() => Promise.reject(chromiumFailure()), pick);
    importer.mockRejectedValue(chromiumFailure(`${CHUNK}?retry=1`));
    mount(section.Component);

    fireEvent.click(await screen.findByRole('button', { name: label('tryAgain') }));
    await vi.waitFor(() => expect(importer).toHaveBeenCalledTimes(1));
    // The retry suspends first (the failed state hidden under the fallback), then fails.
    await vi.waitFor(() => expect(screen.queryByText('loading')).toBeNull());
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.getByRole('button', { name: label('reloadPage') }).className).toContain(
      'ui-color-primary'
    );
    expect(screen.queryByRole('button', { name: label('tryAgain') })).toBeNull();

    // A later mount (the window opened again) goes straight to the reload, without importing.
    cleanup();
    mount(section.Component);
    expect(await screen.findByRole('button', { name: label('reloadPage') })).toBeTruthy();
    expect(screen.queryByRole('button', { name: label('tryAgain') })).toBeNull();
    expect(importer).toHaveBeenCalledTimes(1);
  });

  it('keeps the retried chunk: preload and a new mount do not go back to the failed one', async () => {
    const first = vi.fn(() => Promise.reject(chromiumFailure()));
    const section = recoverableLazy(first, pick);
    importer.mockResolvedValue(sectionModule);
    mount(section.Component);
    fireEvent.click(await screen.findByRole('button', { name: label('tryAgain') }));
    expect(await screen.findByText('section body')).toBeTruthy();

    expect(section.preload()).toBeUndefined();
    cleanup();
    mount(section.Component);
    expect(screen.getByText('section body')).toBeTruthy();
    expect(first).toHaveBeenCalledTimes(1);
    expect(importer).toHaveBeenCalledTimes(1);
  });

  it('preload after a failure does nothing and does not throw', async () => {
    const first = vi.fn(() => Promise.reject(chromiumFailure()));
    const section = recoverableLazy(first, pick);
    await expect(section.preload()).resolves.toBeUndefined();
    expect(() => section.preload()).not.toThrow();
    expect(section.preload()).toBeUndefined();
    expect(first).toHaveBeenCalledTimes(1);
    expect(importer).not.toHaveBeenCalled();
  });

  it('a load the heal answered with nothing (main.tsx is reloading) is a failure, not a hang', async () => {
    // vite:preloadError prevented → the preload helper resolves undefined; picking from it throws.
    const section = recoverableLazy(
      () => Promise.resolve(undefined as unknown as typeof sectionModule),
      pick
    );
    mount(section.Component);
    expect(await screen.findByRole('button', { name: label('reloadPage') })).toBeTruthy();
    expect(screen.queryByRole('button', { name: label('tryAgain') })).toBeNull();
    expect(section.preload()).toBeUndefined();
  });

  it('a slow failure is drawn once: mounts share one attempt instead of starting it over', async () => {
    // A mount that suspends is discarded before it commits; a lazy made per mount looped here.
    const first = vi.fn(
      () =>
        new Promise<typeof sectionModule>((_resolve, reject) =>
          setTimeout(() => reject(chromiumFailure()), 20)
        )
    );
    const section = recoverableLazy(first, pick);
    importer.mockResolvedValue(sectionModule);
    mount(section.Component);
    expect(await screen.findByRole('button', { name: label('tryAgain') })).toBeTruthy();
    // No pause here: the old loop never drew this state at all, so reaching it is the proof.
    expect(first).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: label('tryAgain') }));
    expect(await screen.findByText('section body')).toBeTruthy();
    expect(importer).toHaveBeenCalledTimes(1);
  });

  it('hands a dialog its retry, or null when only the reload can help', async () => {
    const renderFailed = vi.fn((_props: object, retry: (() => void) | null) => (
      <p>{retry ? 'can retry' : 'reload only'}</p>
    ));
    const ok = recoverableLazy(() => Promise.reject(chromiumFailure()), pick, renderFailed);
    mount(ok.Component);
    expect(await screen.findByText('can retry')).toBeTruthy();
    cleanup();
    const dead = recoverableLazy(
      () => Promise.reject(new Error('Unable to preload CSS')),
      pick,
      renderFailed
    );
    mount(dead.Component);
    expect(await screen.findByText('reload only')).toBeTruthy();
  });
});
