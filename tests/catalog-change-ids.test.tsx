// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CatalogUpdateProfile, CatalogUpdateProfilePatch } from '@video-compressor/shared';

const { track } = vi.hoisted(() => ({ track: vi.fn() }));
vi.mock('../apps/web/src/analytics/service', () => ({ analytics: { track } }));
vi.mock('../apps/web/src/team/TeamContext', () => ({
  useTeam: () => ({ can: () => true }),
  useOptionalTeam: () => null,
  useLegacyCatalogImageSettings: () => true
}));

import { setPrivateCacheScope } from '../apps/web/src/team/private-cache-scope';
import { CatalogBulkEditor } from '../apps/web/src/team/catalog-updater/CatalogBulkEditor';
import {
  CatalogDefaultsEditor,
  type CatalogDefaultsClient
} from '../apps/web/src/team/catalog-updater/CatalogDefaultsEditor';
import {
  CatalogIconControls,
  CatalogIconLegend
} from '../apps/web/src/team/catalog-updater/CatalogIconControls';
import { catalogFieldAllowed } from '../apps/web/src/team/catalog-updater/catalogFieldAllowed';
import { profilePatchMatches } from '../apps/web/src/team/catalog-updater/profilePatchMatches';

// Owner, 2026-12-05: an «ID» button between the video and the texts. On (the default) an update
// changes the product IDs; off keeps them.
const profile = (overrides: Partial<CatalogUpdateProfile> = {}): CatalogUpdateProfile => ({
  catalogId: 'catalog-1',
  refreshImages: true,
  refreshTexts: true,
  growProducts: false,
  randomLinkVariation: true,
  restitch: false,
  version: 1,
  updatedAt: '2026-12-05T10:00:00Z',
  ...overrides
});

beforeEach(() => {
  setPrivateCacheScope('47000000-0000-4000-8000-000000000001', 'owner');
  localStorage.setItem('language', 'en');
  track.mockReset();
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

const fieldsShown = () =>
  screen.getAllByRole('button').map(button => button.getAttribute('data-catalog-field'));

describe('the ID button of a catalog row', () => {
  it('stands between the video and the texts, and switches the choice', async () => {
    const onChange = vi.fn();
    render(
      <CatalogIconControls profile={profile({ changeIds: true })} name="Test" onChange={onChange} />
    );
    const fields = fieldsShown();
    expect(fields.indexOf('changeIds')).toBeGreaterThan(fields.indexOf('restitch'));
    expect(fields.indexOf('changeIds')).toBe(fields.indexOf('refreshTexts') - 1);
    const button = screen.getByRole('button', { name: 'Product IDs · On: Test' });
    expect(button.getAttribute('aria-pressed')).toBe('true');
    await userEvent.click(button);
    expect(onChange).toHaveBeenCalledWith('changeIds', false);
  });

  it('reads as off for a catalog that keeps its IDs', () => {
    render(
      <CatalogIconControls
        profile={profile({ changeIds: false })}
        name="Test"
        onChange={() => {}}
      />
    );
    expect(
      screen.getByRole('button', { name: 'Product IDs · Off: Test' }).getAttribute('aria-pressed')
    ).toBe('false');
  });

  it('is not shown by a server that always changes IDs', () => {
    render(<CatalogIconControls profile={profile()} name="Test" onChange={() => {}} />);
    expect(fieldsShown()).not.toContain('changeIds');
  });

  it('is offered to a catalog of several videos and to one of pictures', () => {
    const videos = profile({
      changeIds: true,
      creativeKind: 'video',
      creatives: [
        { alias: 'a', kind: 'video' },
        { alias: 'b', kind: 'video' }
      ]
    });
    const pictures = profile({ changeIds: true, creativeKind: 'image' });
    expect(catalogFieldAllowed(videos, 'changeIds')).toBe(true);
    expect(catalogFieldAllowed(videos, 'growProducts')).toBe(false);
    expect(catalogFieldAllowed(pictures, 'changeIds')).toBe(true);
    expect(catalogFieldAllowed(pictures, 'restitch')).toBe(false);
    expect(catalogFieldAllowed(profile(), 'changeIds')).toBe(false);
    render(<CatalogIconControls profile={pictures} name="Test" onChange={() => {}} />);
    expect(fieldsShown()).toEqual(['changeIds', 'refreshTexts']);
  });

  it('is explained in the legend only where it is offered', () => {
    const view = render(<CatalogIconLegend teamId="space" onOpenSettings={() => {}} ids />);
    expect(screen.getByText('Product IDs')).toBeTruthy();
    expect(screen.getByText(/When off, products keep their IDs/)).toBeTruthy();
    view.unmount();
    render(<CatalogIconLegend teamId="space" onOpenSettings={() => {}} />);
    expect(screen.queryByText('Product IDs')).toBeNull();
  });

  it('counts as saved only when the server holds the same choice', () => {
    const snapshot = { profile: profile({ changeIds: false }), interval: null };
    expect(profilePatchMatches(snapshot, { changeIds: false })).toBe(true);
    expect(profilePatchMatches(snapshot, { changeIds: true })).toBe(false);
  });
});

describe('the ID choice for new catalogs', () => {
  function client(changeIds: boolean | undefined) {
    const values: Record<string, boolean> = {
      RestitchDefault: false,
      RandomLinkVariation: true,
      RefreshImages: true,
      RefreshTexts: true,
      Grow: false
    };
    if (changeIds !== undefined) values.ChangeIds = changeIds;
    const api = {} as CatalogDefaultsClient;
    for (const suffix of Object.keys(values)) {
      Object.assign(api, {
        [`getCatalogUpdater${suffix}`]: vi.fn(async () => values[suffix]),
        [`setCatalogUpdater${suffix.replace('Default', '')}`]: vi.fn(
          async (_team: string, value: boolean) => {
            values[suffix] = value;
            return value;
          }
        )
      });
    }
    return api;
  }

  it('is a tick that is on by default, saved with the rest, and named when off', async () => {
    const api = client(true);
    const user = userEvent.setup();
    render(<CatalogDefaultsEditor teamId="space" client={api} open />);
    const tick = await screen.findByRole('checkbox', { name: 'Change product IDs' });
    expect(tick).toHaveProperty('checked', true);
    const trigger = screen.getByRole('button', { name: /Updates for new catalogs/ });
    // Changing IDs is what every update did: the folded line does not repeat it.
    expect(trigger.textContent).not.toContain('product IDs');
    await user.click(tick);
    await user.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(api.setCatalogUpdaterChangeIds).toHaveBeenCalled());
    expect(vi.mocked(api.setCatalogUpdaterChangeIds!).mock.calls[0]!.slice(0, 2)).toEqual([
      'space',
      false
    ]);
    await screen.findByText('Defaults saved');
    expect(trigger.textContent).toContain('Keep product IDs');
  });

  it('is left out by a client that cannot read it, and the other ticks still load', async () => {
    render(<CatalogDefaultsEditor teamId="space" client={client(undefined)} open />);
    await screen.findByRole('checkbox', { name: 'Change names, descriptions and prices' });
    expect(screen.queryByRole('checkbox', { name: 'Change product IDs' })).toBeNull();
  });
});

describe('the ID choice for several catalogs at once', () => {
  const item = (id: string, overrides: Partial<CatalogUpdateProfile>) => ({
    catalogId: id,
    name: `Catalog ${id}`,
    profile: profile({ catalogId: id, ...overrides }),
    interval: null
  });

  it('is saved to every chosen catalog, also one of pictures', async () => {
    const save = vi.fn(async (id: string, _version: number, patch: CatalogUpdateProfilePatch) => ({
      ...profile({ catalogId: id, changeIds: true }),
      ...patch,
      version: 2
    }));
    render(
      <CatalogBulkEditor
        items={[
          item('A', { changeIds: true }),
          item('B', { changeIds: true, creativeKind: 'image' })
        ]}
        save={save}
        onSaved={() => {}}
      />
    );
    await userEvent.click(screen.getByRole('button', { name: 'Product IDs · On' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Off' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(save.mock.calls.map(([id, , patch]) => [id, patch])).toEqual([
      ['A', { changeIds: false }],
      ['B', { changeIds: false }]
    ]);
  });

  it('is not offered when one of the catalogs comes from a server without it', () => {
    render(
      <CatalogBulkEditor
        items={[item('A', { changeIds: true }), item('B', {})]}
        save={vi.fn()}
        onSaved={() => {}}
      />
    );
    expect(screen.queryByRole('button', { name: /Product IDs/ })).toBeNull();
  });
});
