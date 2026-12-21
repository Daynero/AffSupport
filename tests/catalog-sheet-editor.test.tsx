// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ROLE_PERMISSIONS, type CatalogSheet } from '@video-compressor/shared';
import type { CatalogRegistryRow, TeamContextSnapshot } from '../apps/web/src/api/team';
import { TeamApiError } from '../apps/web/src/api/team';
import type { CatalogSheetClient } from '../apps/web/src/api/catalog-sheet';
import { ToastProvider } from '../apps/web/src/components/toast';
import { TeamProvider } from '../apps/web/src/team/TeamContext';
import { setPrivateCacheScope } from '../apps/web/src/team/private-cache-scope';
import { CatalogSheetEditor } from '../apps/web/src/team/catalog-updater/CatalogSheetEditor';
import { UpdaterRowActions } from '../apps/web/src/team/catalog-updater/UpdaterRowActions';

/**
 * 081: «Редагувати таблицю». Changed cells, the ID among them, are saved together in one press and
 * are one-off (the next update rebuilds them); a removed product stays pale in its place. A
 * catalog of 2 500 products opens a page at a time.
 */

const ACTOR = '81000000-0000-4000-8000-000000000001';
const TEAM_ID = '81000000-0000-4000-8000-000000000002';
const CATALOG = '81000000-0000-4000-8000-000000000003';

const owned: TeamContextSnapshot = {
  id: TEAM_ID,
  name: 'Creatives',
  role: 'owner',
  permissions: DEFAULT_ROLE_PERMISSIONS.owner,
  connectionState: 'connected'
};
const row = {
  catalogId: CATALOG,
  name: 'TR 81 catalog',
  sheetUrl: 'https://feeds.test/feeds/a.csv',
  videoId: null,
  videoName: null,
  folderName: 'Polo',
  productCount: 3,
  createdAt: '2026-12-01T10:00:00.000Z',
  lastUpdatedAt: '2026-12-04T10:00:00.000Z',
  updateCount: 3,
  inUpdater: true,
  lastUpdateError: null,
  updateInterval: null,
  nextRunAt: null,
  updatePending: false,
  updateStage: null,
  restitchProgress: null,
  restitchStage: null,
  folderDriveId: null
} as unknown as CatalogRegistryRow;

const product = (n: number, extra: Partial<CatalogSheet['rows'][number]> = {}) => ({
  id: `id-${n}`,
  title: `Polo ${n}`,
  description: 'Knit',
  availability: 'in stock',
  price: '12,00 USD',
  link: `https://shop.test/${n}`,
  imageLink: `https://img.test/${n}.jpg`,
  ...extra
});
const sheet = (patch: Partial<CatalogSheet> = {}): CatalogSheet => ({
  catalogId: CATALOG,
  backend: 'r2',
  kind: 'video',
  revision: '',
  busy: false,
  rows: [product(1, { title: 'Mine' }), product(2), product(3)],
  ...patch
});
const client = (read: CatalogSheet = sheet()) =>
  ({
    read: vi.fn().mockResolvedValue(read),
    save: vi.fn().mockImplementation(async input => ({
      editId: input.editId,
      state: 'saved',
      errorCode: null,
      revision: input.editId
    })),
    status: vi.fn()
  }) satisfies CatalogSheetClient;

function open(api: CatalogSheetClient, onClose = vi.fn(), onChanged = vi.fn()) {
  render(
    <ToastProvider>
      <CatalogSheetEditor
        teamId={TEAM_ID}
        row={row}
        client={api}
        onClose={onClose}
        onChanged={onChanged}
      />
    </ToastProvider>
  );
  return { onClose, onChanged };
}

beforeEach(() => {
  localStorage.setItem('language', 'en');
  setPrivateCacheScope(ACTOR, TEAM_ID);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  setPrivateCacheScope(null, '');
  localStorage.clear();
});

describe('the catalog sheet editor', () => {
  it('shows the products with nothing that promises updates keep a hand edit', async () => {
    const api = client();
    open(api);
    const dialog = await screen.findByRole('dialog', { name: 'TR 81 catalog' });
    expect(await within(dialog).findByText('Mine')).toBeTruthy();
    expect(within(dialog).getByText('id-3')).toBeTruthy();
    // Owner, 2026-12-05: edits are one-off — no pin mark, no «return automatic», no footer note.
    expect(within(dialog).queryAllByRole('button', { name: /automatic/iu })).toHaveLength(0);
    expect(dialog.textContent).not.toMatch(/by hand|keep what you change/iu);
    // Nothing in an R2 space names Google.
    expect(dialog.textContent).not.toMatch(/google|drive/iu);
    expect(api.read).toHaveBeenCalledWith({
      teamId: TEAM_ID,
      catalogId: CATALOG,
      expectedActorId: ACTOR
    });
  });

  it('saves typed cells, an ID and a removed row in one press', async () => {
    const user = userEvent.setup();
    const api = client();
    const { onClose, onChanged } = open(api);
    await screen.findByText('Mine');
    await user.click(screen.getByRole('button', { name: 'Price, product 2' }));
    const price = screen.getByRole('textbox', { name: 'Price, product 2' });
    await user.clear(price);
    await user.type(price, '15,50 USD{Enter}');
    await user.click(screen.getByRole('button', { name: 'ID, product 1' }));
    const id = screen.getByRole('textbox', { name: 'ID, product 1' });
    await user.clear(id);
    await user.type(id, 'my-own-1{Enter}');
    expect(screen.getByText('my-own-1')).toBeTruthy();
    const third = screen.getByRole('row', { name: 'Product 3' });
    await user.click(within(third).getByRole('button', { name: 'Remove row' }));
    expect(third.className).toContain('is-removed');
    await user.click(screen.getByRole('button', { name: 'Save (3)' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onChanged).toHaveBeenCalled();
    const request = api.save.mock.calls[0]![0];
    expect(request).toMatchObject({
      teamId: TEAM_ID,
      catalogId: CATALOG,
      revision: '',
      productCount: 3
    });
    expect(request.changes).toEqual(
      expect.arrayContaining([
        { row: 1, column: 'price', value: '15,50 USD' },
        { row: 0, column: 'id', value: 'my-own-1' },
        { row: 2, column: 'availability', value: 'out of stock' }
      ])
    );
    expect(request).not.toHaveProperty('current');
  });

  it('holds back an ID another product has', async () => {
    const user = userEvent.setup();
    open(client());
    await screen.findByText('Mine');
    await user.click(screen.getByRole('button', { name: 'ID, product 1' }));
    const id = screen.getByRole('textbox', { name: 'ID, product 1' });
    await user.clear(id);
    await user.type(id, 'id-2{Enter}');
    expect(screen.getByText('Another product already has this ID.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Save (1)' }) as HTMLButtonElement).disabled).toBe(
      true
    );
  });

  it('brings a product taken off sale back with «in stock»', async () => {
    const user = userEvent.setup();
    const api = client(
      sheet({ rows: [product(1), product(2, { availability: 'out of stock' }), product(3)] })
    );
    open(api);
    await screen.findByText('Polo 1');
    const second = screen.getByRole('row', { name: 'Product 2' });
    expect(second.className).toContain('is-removed');
    await user.click(within(second).getByRole('button', { name: 'Bring the row back' }));
    await user.click(screen.getByRole('button', { name: 'Save (1)' }));
    await waitFor(() => expect(api.save).toHaveBeenCalled());
    expect(api.save.mock.calls[0]![0].changes).toEqual([
      { row: 1, column: 'availability', value: 'in stock' }
    ]);
  });

  it('holds a bad value back with its reason, and Escape drops the typing', async () => {
    const user = userEvent.setup();
    open(client());
    await screen.findByText('Mine');
    await user.click(screen.getByRole('button', { name: 'Link, product 2' }));
    const link = screen.getByRole('textbox', { name: 'Link, product 2' });
    await user.clear(link);
    await user.type(link, 'shop.test/x{Enter}');
    expect(screen.getByText('The link must start with https://')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Save (1)' }) as HTMLButtonElement).disabled).toBe(
      true
    );

    await user.click(screen.getByRole('button', { name: 'Title, product 3' }));
    await user.type(screen.getByRole('textbox', { name: 'Title, product 3' }), ' new{Escape}');
    expect(screen.getByText('Polo 3')).toBeTruthy();
    expect(screen.getByRole('dialog', { name: 'TR 81 catalog' })).toBeTruthy();
  });

  it('holds back a pasted tab, which the database refuses (Vady 9eff2f2c)', async () => {
    const user = userEvent.setup();
    open(client());
    await screen.findByText('Mine');
    await user.click(screen.getByRole('button', { name: 'Title, product 2' }));
    const title = screen.getByRole('textbox', { name: 'Title, product 2' });
    await user.clear(title);
    await user.click(title);
    await user.paste('Polo\tred');
    await user.keyboard('{Enter}');
    expect(screen.getByText('No line breaks or tabs.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Save (1)' }) as HTMLButtonElement).disabled).toBe(
      true
    );
  });

  it('does not offer a save the server would refuse for carrying over 400 changes (Vady 9eff2f2c)', async () => {
    const user = userEvent.setup();
    open(client(sheet({ rows: Array.from({ length: 402 }, (_, n) => product(n + 1)) })));
    await screen.findByText('Polo 1');
    const removePage = () => {
      for (const button of screen.getAllByRole('button', { name: 'Remove row' }))
        if (!(button as HTMLButtonElement).disabled) fireEvent.click(button);
    };
    for (let page = 1; page <= 4; page++) {
      removePage();
      await user.click(screen.getByRole('button', { name: 'Next' }));
    }
    // 400 changes: the most one save takes.
    const save = screen.getByRole('button', { name: 'Save (400)' }) as HTMLButtonElement;
    expect(save.disabled).toBe(false);
    removePage();
    const over = screen.getByRole('button', { name: 'Save (401)' }) as HTMLButtonElement;
    expect(over.disabled).toBe(true);
    expect(screen.getByText(/takes up to 400 changes/u)).toBeTruthy();
  }, 120_000);

  it('keeps the last product shown', async () => {
    const user = userEvent.setup();
    open(client(sheet({ rows: [product(1), product(2)] })));
    await screen.findByText('Polo 1');
    await user.click(
      within(screen.getByRole('row', { name: 'Product 1' })).getByRole('button', {
        name: 'Remove row'
      })
    );
    const last = within(screen.getByRole('row', { name: 'Product 2' })).getByRole('button', {
      name: 'Remove row'
    }) as HTMLButtonElement;
    expect(last.disabled).toBe(true);
  });

  it('a busy catalog says so and does not save; a newer sheet asks to open it again', async () => {
    const user = userEvent.setup();
    const api = client();
    api.save.mockRejectedValueOnce(new TeamApiError('SOURCE_CHANGED', false));
    open(api);
    await screen.findByText('Mine');
    await user.click(screen.getByRole('button', { name: 'Title, product 2' }));
    await user.type(screen.getByRole('textbox', { name: 'Title, product 2' }), '!{Enter}');
    await user.click(screen.getByRole('button', { name: 'Save (1)' }));
    expect(
      await screen.findByText('Someone has just changed this table. Open it again.')
    ).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Open again' }));
    await waitFor(() => expect(api.read).toHaveBeenCalledTimes(2));

    cleanup();
    open(client(sheet({ busy: true })));
    expect(
      await screen.findByText('The catalog is updating. Try saving in a minute.')
    ).toBeTruthy();
  });

  it('a failed read offers a retry', async () => {
    const user = userEvent.setup();
    const api = client();
    api.read.mockRejectedValueOnce(new TeamApiError('STORAGE_UNAVAILABLE', true));
    open(api);
    expect(await screen.findByText('Could not read the catalog table.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Mine')).toBeTruthy();
  });
});

describe('the row menu', () => {
  it('offers «Edit table» to an editor, and not while a publication writes the sheet', async () => {
    const user = userEvent.setup();
    const renderMenu = (r: CatalogRegistryRow) =>
      render(
        <ToastProvider>
          <TeamProvider realtime={false} initialTeams={[owned]}>
            <UpdaterRowActions
              row={r}
              teamId={TEAM_ID}
              permissions={DEFAULT_ROLE_PERMISSIONS.owner}
              onChanged={vi.fn()}
              onConfigure={vi.fn()}
            />
          </TeamProvider>
        </ToastProvider>
      );
    renderMenu(row);
    await user.click(screen.getByRole('button', { name: /^Actions for/ }));
    const item = await screen.findByRole('menuitem', { name: /^Edit table/ });
    expect(item.getAttribute('aria-disabled')).not.toBe('true');

    cleanup();
    renderMenu({
      ...row,
      videoPublication: { jobState: 'applying' }
    } as unknown as CatalogRegistryRow);
    await user.click(screen.getByRole('button', { name: /^Actions for/ }));
    const locked = await screen.findByRole('menuitem', { name: /^Edit table/ });
    expect(locked.getAttribute('aria-disabled')).toBe('true');
  });

  it('opens 2 500 products a page at a time and finds a clash across pages', async () => {
    const user = userEvent.setup();
    const rows = Array.from({ length: 2500 }, (_, n) => product(n + 1));
    const started = performance.now();
    open(client(sheet({ rows })));
    await screen.findByText('Polo 2');
    const opened = performance.now() - started;
    // One page drawn, not the whole catalog (owner, 2026-12-05: 2 500 rows hung the page).
    expect(screen.getAllByRole('row', { name: /^Product \d+$/ })).toHaveLength(100);
    expect(screen.queryByText('Polo 101')).toBeNull();
    expect(screen.getByText('1 / 25')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('Polo 101')).toBeTruthy();
    expect(screen.queryByText('Polo 2')).toBeNull();

    // An ID typed on page 2 that the last product already has.
    await user.click(screen.getByRole('button', { name: 'ID, product 101' }));
    const id = screen.getByRole('textbox', { name: 'ID, product 101' });
    await user.clear(id);
    await user.type(id, 'id-2500{Enter}');
    expect(screen.getByText('Another product already has this ID.')).toBeTruthy();
    // Away from it, the footer says where the problem is and takes the person there.
    await user.click(screen.getByRole('button', { name: 'Previous' }));
    await user.click(screen.getByRole('button', { name: 'Fix a cell on page 2' }));
    expect(screen.getByText('Another product already has this ID.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Save (1)' }) as HTMLButtonElement).disabled).toBe(
      true
    );
    // A generous bound: only a page is drawn, so this is far from the seconds it once took.
    expect(opened).toBeLessThan(5000);
  }, 60_000);
});
