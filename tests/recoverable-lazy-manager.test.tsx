// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { initialLanguage, translate } from '../apps/web/src/i18n';
import { LazyCatalogUpdaterDialog } from '../apps/web/src/team/catalog-updater/LazyCatalogUpdaterDialog';

vi.mock('../apps/web/src/lib/navigation-analytics', async importOriginal => ({
  ...(await importOriginal<typeof import('../apps/web/src/lib/navigation-analytics')>()),
  reportChunkFailure: vi.fn()
}));
// The manager's chunk will not load, and the error names no address (as in Safari).
vi.mock('../apps/web/src/team/catalog-updater/CatalogUpdaterDialog', () => {
  throw new TypeError('Importing a module script failed.');
});

afterEach(cleanup);

describe('LazyCatalogUpdaterDialog when the manager will not load', () => {
  it('keeps the window and offers one action, the reload, as the primary one', async () => {
    const reloadPage = translate(initialLanguage(), 'reloadPage');
    render(
      <LazyCatalogUpdaterDialog
        {...({ onClose: vi.fn() } as unknown as Parameters<typeof LazyCatalogUpdaterDialog>[0])}
      />
    );
    const reload = await screen.findByRole('button', { name: reloadPage });
    expect(reload.className).toContain('ui-color-primary');
    const dialog = screen.getByRole('dialog');
    expect(
      within(dialog).queryByRole('button', { name: translate(initialLanguage(), 'tryAgain') })
    ).toBeNull();
    // The window's own close stays; the reload is the only action of the failed state.
    expect(reload.closest('.chunk-failed-actions')?.querySelectorAll('button')).toHaveLength(1);
  });
});
