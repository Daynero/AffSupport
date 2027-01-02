// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CatalogUpdateProfile, CatalogUpdateProfilePatch } from '@video-compressor/shared';
const { track } = vi.hoisted(() => ({ track: vi.fn() }));
vi.mock('../apps/web/src/analytics/service', () => ({ analytics: { track } }));
import { TeamApiError, type CatalogUpdaterInterval } from '../apps/web/src/api/team';
import { CatalogBulkEditor } from '../apps/web/src/team/catalog-updater/CatalogBulkEditor';
import { en } from '../apps/web/src/locales/en';
const profile = (id: string): CatalogUpdateProfile => ({
  catalogId: id,
  refreshImages: true,
  refreshTexts: true,
  growProducts: false,
  randomLinkVariation: true,
  restitch: false,
  version: 1,
  updatedAt: '2026-10-18T10:00:00Z'
});
const items = ['A', 'B'].map(id => ({
  catalogId: id,
  name: `Catalog ${id}`,
  profile: profile(id),
  interval: null
}));
const written = new Map<string, CatalogUpdateProfilePatch>();
const readSaved = async (id: string) => ({
  profile: { ...profile(id), ...written.get(id), version: 2 },
  interval: written.get(id)?.updateInterval ?? null
});
beforeEach(() => {
  localStorage.setItem('language', 'en');
  track.mockReset();
  written.clear();
});
afterEach(() => {
  cleanup();
  localStorage.clear();
});
async function setDaily() {
  await userEvent.click(screen.getByRole('radio', { name: 'Change' }));
  await userEvent.click(
    screen.getByRole('button', { name: /Frequency to save with the selected settings/ })
  );
  await userEvent.click(await screen.findByRole('button', { name: 'Every day' }));
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
}
/** One parameter's three-way choice: «Keep · On · Off». */
async function choose(group: string | RegExp, option: string) {
  await userEvent.click(
    within(screen.getByRole('radiogroup', { name: group })).getByRole('radio', { name: option })
  );
}
describe('bulk editor partial results', () => {
  it('retains successful rows while retrying only failed rows and emits delivery after commit', async () => {
    let failedOnce = false;
    const save = vi.fn(async (id: string, _version: number, patch: CatalogUpdateProfilePatch) => {
      written.set(id, patch);
      if (id === 'B' && !failedOnce) {
        failedOnce = true;
        throw new TeamApiError('PERMISSION_DENIED', false);
      }
      return { ...profile(id), version: 2 };
    });
    const visibleTerminals: Array<{ event: string; text: string }> = [];
    track.mockImplementation((event: string) => {
      if (event === 'operation_failed' || event === 'operation_completed')
        visibleTerminals.push({ event, text: document.body.textContent ?? '' });
    });
    render(
      <CatalogBulkEditor
        items={items}
        save={save}
        read={readSaved}
        onSaved={() => {}}
        onClose={() => {}}
      />
    );
    await setDaily();
    await userEvent.click(screen.getByRole('button', { name: /^Save for/ }));
    await screen.findByText('Saved 1 catalogs');
    expect(visibleTerminals[0]?.event).toBe('operation_failed');
    expect(visibleTerminals[0]?.text).toContain('Catalog A');
    expect(visibleTerminals[0]?.text).toContain('Saved 1 catalogs');
    await userEvent.click(screen.getByRole('button', { name: /^Save for/ }));
    await screen.findByText('Saved 2 catalogs');
    expect(save.mock.calls.map(call => call[0])).toEqual(['A', 'B', 'B']);
    const details = screen.getByText('Results for 2 catalogs').closest('details')!;
    expect(within(details).getByText(/Catalog A: Saved/)).toBeTruthy();
    expect(within(details).getByText(/Catalog B: Saved/)).toBeTruthy();
    expect(visibleTerminals.at(-1)?.event).toBe('operation_completed');
    expect(visibleTerminals.at(-1)?.text).toContain('Saved 2 catalogs');
    const starts = track.mock.calls.filter(([event]) => event === 'operation_started');
    expect(starts).toHaveLength(2);
    expect(starts[0][1].attempt_id).not.toBe(starts[1][1].attempt_id);
    expect(starts[0][1].flow_id).toBe(starts[1][1].flow_id);
    expect(screen.getByRole('button', { name: /^Save for/ }).hasAttribute('disabled')).toBe(true);
  });
  it('can keep mixed frequencies after choosing one and apply only the remaining field', async () => {
    const mixed = items.map((item, index) => ({
      ...item,
      interval: index === 0 ? ('1h' as const) : ('1d' as const)
    }));
    const save = vi.fn(async (id: string) => ({ ...profile(id), version: 2 }));
    render(<CatalogBulkEditor items={mixed} save={save} onSaved={() => {}} onClose={() => {}} />);
    await setDaily();
    await choose('Replace video', 'Turn on');
    await choose('Frequency', 'Keep');
    // Keeping the schedule drops the picker: nothing about the frequency is sent.
    expect(
      screen.queryByRole('button', { name: /Frequency to save with the selected settings/ })
    ).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /^Save for/ }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(save).toHaveBeenCalledWith('A', 1, { restitch: true });
    expect(save).toHaveBeenCalledWith('B', 1, { restitch: true });
  });

  it('bounds large selections to four simultaneous writes and preserves every result', async () => {
    const many = Array.from({ length: 11 }, (_, index) => ({
      catalogId: String(index),
      name: `Catalog ${index}`,
      profile: profile(String(index)),
      interval: null
    }));
    let active = 0;
    let maxActive = 0;
    const releases: Array<() => void> = [];
    const save = vi.fn(async (id: string, _version: number, patch: CatalogUpdateProfilePatch) => {
      written.set(id, patch);
      active++;
      maxActive = Math.max(active, maxActive);
      await new Promise<void>(resolve => releases.push(resolve));
      active--;
      return { ...profile(id), version: 2 };
    });
    const onPendingChange = vi.fn();
    const { unmount } = render(
      <CatalogBulkEditor
        items={many}
        read={readSaved}
        save={save}
        onSaved={() => {}}
        onClose={() => {}}
        onPendingChange={onPendingChange}
      />
    );
    await setDaily();
    await userEvent.click(screen.getByRole('button', { name: /^Save for/ }));
    expect(save).toHaveBeenCalledTimes(4);
    for (let batch = 0; batch < 3; batch++) {
      await act(async () => {
        releases.splice(0).forEach(release => release());
      });
    }
    await screen.findByText('Saved 11 catalogs');
    expect(maxActive).toBe(4);
    expect(save).toHaveBeenCalledTimes(11);
    expect(
      screen.getByText('Results for 11 catalogs').closest('details')!.querySelectorAll('li')
    ).toHaveLength(11);
    expect(onPendingChange).toHaveBeenLastCalledWith(false);
    unmount();
    expect(onPendingChange).toHaveBeenLastCalledWith(false);
  });

  it('guards browser exit while draft or request is pending and releases after confirmed save', async () => {
    let resolve!: (profile: CatalogUpdateProfile) => void;
    const save = vi.fn((id: string, _version: number, patch: CatalogUpdateProfilePatch) => {
      written.set(id, patch);
      return new Promise<CatalogUpdateProfile>(done => {
        resolve = done;
      });
    });
    render(
      <CatalogBulkEditor
        items={[items[0]]}
        save={save}
        read={readSaved}
        onSaved={() => {}}
        onClose={() => {}}
      />
    );
    const event = () => new Event('beforeunload', { cancelable: true });
    expect(window.dispatchEvent(event())).toBe(true);
    await setDaily();
    expect(window.dispatchEvent(event())).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: /^Save for/ }));
    expect(window.dispatchEvent(event())).toBe(false);
    resolve({ ...profile('A'), version: 2 });
    await waitFor(() => expect(window.dispatchEvent(event())).toBe(true));
  });
});

it('confirms a committed bulk save by readback after its response is lost', async () => {
  let stored = profile('A');
  const save = vi.fn(async () => {
    stored = { ...stored, restitch: true, version: 2 };
    throw new TypeError('lost response');
  });
  const read = vi.fn(async () => ({ profile: stored, interval: null }));
  render(
    <CatalogBulkEditor
      items={items.slice(0, 1)}
      save={save}
      read={read}
      onSaved={() => {}}
      onClose={() => {}}
    />
  );
  await choose('Replace video', 'Turn on');
  await userEvent.click(screen.getByRole('button', { name: /^Save for/ }));
  await screen.findByText('Saved 1 catalogs');
  expect(save).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledTimes(1);
});
it('rechecks an unknown save without repeating its mutation', async () => {
  const save = vi.fn().mockRejectedValue(new TypeError('lost response'));
  const read = vi
    .fn()
    .mockRejectedValueOnce(new TypeError('offline'))
    .mockRejectedValueOnce(new TypeError('offline'))
    .mockResolvedValue({
      profile: { ...profile('A'), version: 2, restitch: true },
      interval: null
    });
  render(
    <CatalogBulkEditor
      items={items.slice(0, 1)}
      save={save}
      read={read}
      onSaved={() => {}}
      onClose={() => {}}
    />
  );
  await choose('Replace video', 'Turn on');
  await userEvent.click(screen.getByRole('button', { name: /^Save for/ }));
  expect(await screen.findByRole('button', { name: 'Check current settings' })).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Check current settings' }));
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  await userEvent.click(screen.getByRole('button', { name: 'Check current settings' }));
  await screen.findByText('Saved 1 catalogs');
  expect(save).toHaveBeenCalledTimes(1);
});

it('saves a changed calendar time atomically even when the interval stays daily', async () => {
  const scheduled = {
    ...items[0],
    interval: '1d' as const,
    profile: { ...profile('A'), schedule: { timeZone: 'UTC', weekday: 1, time: '09:00' } }
  };
  const save = vi.fn(async () => ({ ...scheduled.profile, version: 2 }));
  render(
    <CatalogBulkEditor items={[scheduled]} save={save} onSaved={() => {}} onClose={() => {}} />
  );
  await userEvent.click(screen.getByRole('radio', { name: 'Change' }));
  await userEvent.click(
    screen.getByRole('button', { name: /Frequency to save with the selected settings/ })
  );
  fireEvent.change(screen.getByLabelText('Time'), { target: { value: '11:30' } });
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  await userEvent.click(screen.getByRole('button', { name: /^Save for/ }));
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith('A', 1, {
      updateInterval: '1d',
      schedule: { timeZone: 'UTC', weekday: 1, time: '11:30' }
    })
  );
});

it('stops enqueuing the remaining bulk writes after leaving the manager', async () => {
  const many = Array.from({ length: 8 }, (_, index) => ({
    ...items[0]!,
    catalogId: `id-${index}`,
    profile: profile(`id-${index}`)
  }));
  const releases: Array<() => void> = [];
  const save = vi.fn(
    (id: string) =>
      new Promise<CatalogUpdateProfile>(resolve => {
        releases.push(() => resolve({ ...profile(id), version: 2 }));
      })
  );
  const onSaved = vi.fn();
  const view = render(
    <CatalogBulkEditor items={many} save={save} onSaved={onSaved} onClose={() => {}} />
  );
  await setDaily();
  fireEvent.click(screen.getByRole('button', { name: /^Save for/ }));
  expect(save).toHaveBeenCalledTimes(4);
  view.unmount();
  await act(async () => {
    releases.forEach(release => release());
  });
  expect(save).toHaveBeenCalledTimes(4);
  expect(onSaved).not.toHaveBeenCalled();
});

it('undoes a confirmed bulk calendar change with a fresh per-catalog CAS and the original schedule tuple', async () => {
  const profiles = new Map(items.map(item => [item.catalogId, item.profile]));
  const intervals = new Map<string, CatalogUpdaterInterval | null>(
    items.map(item => [item.catalogId, null])
  );
  const read = vi.fn(async (id: string) => ({
    profile: profiles.get(id)!,
    interval: intervals.get(id)!
  }));
  const save = vi.fn(async (id: string, version: number, patch: CatalogUpdateProfilePatch) => {
    const current = profiles.get(id)!;
    if (version !== current.version) throw new TeamApiError('STALE_RESULT', false);
    const { updateInterval, ...settings } = patch;
    if (updateInterval !== undefined) intervals.set(id, updateInterval);
    const next = { ...current, ...settings, version: version + 1 };
    profiles.set(id, next);
    return next;
  });
  render(
    <CatalogBulkEditor
      items={items}
      save={save}
      read={read}
      onSaved={() => {}}
      onClose={() => {}}
    />
  );
  await setDaily();
  await userEvent.click(screen.getByRole('button', { name: /^Save for/ }));
  await screen.findByText('Saved 2 catalogs');
  await userEvent.click(screen.getByRole('button', { name: 'Undo saved changes' }));
  await screen.findByText('Settings restored: 2');
  expect(save.mock.calls.slice(2)).toEqual([
    ['A', 2, { updateInterval: null, schedule: null }],
    ['B', 2, { updateInterval: null, schedule: null }]
  ]);
  expect([...intervals.values()]).toEqual([null, null]);
  expect([...profiles.values()].map(item => item.version)).toEqual([3, 3]);
  // It folds away before it leaves the page.
  await waitFor(() => expect(screen.queryByText('Saved 2 catalogs')).toBeNull());
});

it('never undoes over a newer foreign change and leaves failed original rows untouched', async () => {
  const profiles = new Map(items.map(item => [item.catalogId, item.profile]));
  const save = vi.fn(async (id: string, version: number, patch: CatalogUpdateProfilePatch) => {
    if (id === 'B') throw new TeamApiError('PERMISSION_DENIED', false);
    const current = profiles.get(id)!;
    if (version !== current.version) throw new TeamApiError('STALE_RESULT', false);
    const next = { ...current, ...patch, version: version + 1 };
    profiles.set(id, next);
    return next;
  });
  const read = vi.fn(async (id: string) => ({ profile: profiles.get(id)!, interval: null }));
  render(
    <CatalogBulkEditor
      items={items}
      save={save}
      read={read}
      onSaved={() => {}}
      onClose={() => {}}
    />
  );
  await choose('Replace video', 'Turn on');
  await userEvent.click(screen.getByRole('button', { name: /^Save for/ }));
  await screen.findByText('Saved 1 catalogs');
  profiles.set('A', { ...profiles.get('A')!, refreshImages: false, version: 3 });
  await userEvent.click(screen.getByRole('button', { name: 'Undo saved changes' }));
  await screen.findByText(/A newer change prevents undo\. Edit the current settings\./);
  await waitFor(() =>
    expect(
      track.mock.calls.filter(([event]) => event === 'operation_failed').at(-1)?.[1]
    ).toMatchObject({ error_code: 'CONFLICT' })
  );
  expect(save).toHaveBeenCalledTimes(2);
  expect(profiles.get('A')).toMatchObject({ version: 3, restitch: true, refreshImages: false });
  expect(profiles.get('B')).toMatchObject({ version: 1, restitch: false });
  expect(screen.queryByText(/Settings restored: \d+/)).toBeNull();
});

it('rechecks a lost bulk undo reply without sending the undo mutation twice', async () => {
  let stored = profile('A');
  let unavailable = false;
  const read = vi.fn(async () => {
    if (unavailable) throw new TypeError('read unavailable');
    return { profile: stored, interval: null };
  });
  const save = vi.fn(async (_id: string, version: number, patch: CatalogUpdateProfilePatch) => {
    if (version !== stored.version) throw new TeamApiError('STALE_RESULT', false);
    stored = { ...stored, ...patch, version: version + 1 };
    if (version === 2) {
      unavailable = true;
      throw new TypeError('reply lost after commit');
    }
    return stored;
  });
  render(
    <CatalogBulkEditor
      items={items.slice(0, 1)}
      save={save}
      read={read}
      onSaved={() => {}}
      onClose={() => {}}
    />
  );
  await choose('Replace video', 'Turn on');
  await userEvent.click(screen.getByRole('button', { name: /^Save for/ }));
  await screen.findByText('Saved 1 catalogs');
  await userEvent.click(screen.getByRole('button', { name: 'Undo saved changes' }));
  await screen.findByRole('button', { name: 'Check current settings' });
  expect(save).toHaveBeenCalledTimes(2);
  expect(stored).toMatchObject({ version: 3, restitch: false });
  unavailable = false;
  await userEvent.click(screen.getByRole('button', { name: 'Check current settings' }));
  await screen.findByText('Settings restored: 1');
  expect(save).toHaveBeenCalledTimes(2);
});

it('bounds bulk undo to four writes and stops the remaining queue on unmount', async () => {
  const many = Array.from({ length: 7 }, (_, index) => ({
    catalogId: String(index),
    name: `Catalog ${index}`,
    profile: profile(String(index)),
    interval: null
  }));
  const stored = new Map(many.map(item => [item.catalogId, item.profile]));
  const releases: Array<() => void> = [];
  let active = 0;
  let maximum = 0;
  const save = vi.fn(async (id: string, version: number, patch: CatalogUpdateProfilePatch) => {
    if (version === 2) {
      active++;
      maximum = Math.max(maximum, active);
      await new Promise<void>(resolve => releases.push(resolve));
      active--;
    }
    const next = { ...stored.get(id)!, ...patch, version: version + 1 };
    stored.set(id, next);
    return next;
  });
  const onSaved = vi.fn();
  const onPendingChange = vi.fn();
  const view = render(
    <CatalogBulkEditor
      items={many}
      save={save}
      read={async id => ({ profile: stored.get(id)!, interval: null })}
      onSaved={onSaved}
      onClose={() => {}}
      onPendingChange={onPendingChange}
    />
  );
  await choose('Replace video', 'Turn on');
  await userEvent.click(screen.getByRole('button', { name: /^Save for/ }));
  await screen.findByText('Saved 7 catalogs');
  await userEvent.click(screen.getByRole('button', { name: 'Undo saved changes' }));
  await waitFor(() => expect(save.mock.calls.filter(call => call[1] === 2)).toHaveLength(4));
  expect(maximum).toBe(4);
  expect(onPendingChange).toHaveBeenLastCalledWith(true);
  view.unmount();
  await act(async () => {
    releases.forEach(release => release());
  });
  expect(save.mock.calls.filter(call => call[1] === 2)).toHaveLength(4);
  expect(onSaved).toHaveBeenCalledTimes(1);
  expect(onPendingChange).toHaveBeenLastCalledWith(false);
});

it('drops removed catalogs from the undo queue after its preflight read', async () => {
  const stored = new Map(items.map(item => [item.catalogId, item.profile]));
  const release: Array<() => void> = [];
  const read = vi.fn(
    (id: string) =>
      new Promise<{ profile: CatalogUpdateProfile; interval: null }>(resolve =>
        release.push(() => resolve({ profile: stored.get(id)!, interval: null }))
      )
  );
  const save = vi.fn(async (id: string, version: number, patch: CatalogUpdateProfilePatch) => {
    const next = { ...stored.get(id)!, ...patch, version: version + 1 };
    stored.set(id, next);
    return next;
  });
  const props = { save, read, onSaved: () => {} };
  const view = render(<CatalogBulkEditor items={items} {...props} onClose={() => {}} />);
  await choose('Replace video', 'Turn on');
  await userEvent.click(screen.getByRole('button', { name: /^Save for/ }));
  await screen.findByText('Saved 2 catalogs');
  await userEvent.click(screen.getByRole('button', { name: 'Undo saved changes' }));
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  view.rerender(<CatalogBulkEditor items={items.slice(1)} {...props} onClose={() => {}} />);
  await act(async () => {
    release.forEach(resolve => resolve());
  });
  await screen.findByText('Settings restored: 1');
  expect(save.mock.calls.filter(call => call[1] === 2).map(call => call[0])).toEqual(['B']);
  expect(stored.get('A')!.restitch).toBe(true);
  expect(stored.get('B')!.restitch).toBe(false);
});

it('does not report a late bulk acknowledgement as current after a newer version was observed', async () => {
  let finish!: (value: CatalogUpdateProfile) => void;
  const save = vi.fn(
    () =>
      new Promise<CatalogUpdateProfile>(resolve => {
        finish = resolve;
      })
  );
  const props = { save, onSaved: () => {} };
  const view = render(
    <CatalogBulkEditor items={items.slice(0, 1)} {...props} onClose={() => {}} />
  );
  await choose('Replace video', 'Turn on');
  await userEvent.click(screen.getByRole('button', { name: /^Save for/ }));
  view.rerender(
    <CatalogBulkEditor
      items={[
        {
          ...items[0],
          profile: { ...profile('A'), version: 3, restitch: true, refreshImages: false }
        }
      ]}
      {...props}
      onClose={() => {}}
    />
  );
  await act(async () => {
    finish({ ...profile('A'), version: 2, restitch: true });
  });
  await screen.findByRole('alert');
  expect(screen.queryByText('Saved 1 catalogs')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Undo saved changes' })).toBeNull();
  expect(save).toHaveBeenCalledTimes(1);
});

it('does not send queued saves for catalogs removed from the current selection', async () => {
  const many = Array.from({ length: 5 }, (_, index) => ({
    catalogId: String(index),
    name: `Catalog ${index}`,
    profile: profile(String(index)),
    interval: null
  }));
  const releases: Array<() => void> = [];
  const save = vi.fn(async (id: string) => {
    await new Promise<void>(resolve => releases.push(resolve));
    return { ...profile(id), restitch: true, version: 2 };
  });
  const view = render(
    <CatalogBulkEditor items={many} save={save} onSaved={() => {}} onClose={() => {}} />
  );
  await choose('Replace video', 'Turn on');
  await userEvent.click(screen.getByRole('button', { name: /^Save for/ }));
  expect(save).toHaveBeenCalledTimes(4);
  view.rerender(
    <CatalogBulkEditor items={many.slice(0, 4)} save={save} onSaved={() => {}} onClose={() => {}} />
  );
  await act(async () => releases.splice(0).forEach(release => release()));
  expect(save).toHaveBeenCalledTimes(4);
});
it('stops the queue immediately when the private actor epoch changes', async () => {
  const { setPrivateCacheScope } = await import('../apps/web/src/team/private-cache-scope');
  const many = Array.from({ length: 5 }, (_, index) => ({
    catalogId: String(index),
    name: `Catalog ${index}`,
    profile: profile(String(index)),
    interval: null
  }));
  const releases: Array<() => void> = [];
  const save = vi.fn(async (id: string) => {
    await new Promise<void>(resolve => releases.push(resolve));
    return { ...profile(id), restitch: true, version: 2 };
  });
  const onSaved = vi.fn();
  render(<CatalogBulkEditor items={many} save={save} onSaved={onSaved} onClose={() => {}} />);
  await choose('Replace video', 'Turn on');
  await userEvent.click(screen.getByRole('button', { name: /^Save for/ }));
  await act(async () => {
    setPrivateCacheScope('next-actor', 'changed');
    releases.splice(0).forEach(release => release());
  });
  expect(save).toHaveBeenCalledTimes(4);
  expect(onSaved).not.toHaveBeenCalled();
});

it('does not keep the previous actor bulk-exit guard before its effect cleanup', async () => {
  const { setPrivateCacheScope } = await import('../apps/web/src/team/private-cache-scope');
  setPrivateCacheScope('47000000-0000-4000-8000-000000000001', 'owner');
  render(
    <CatalogBulkEditor
      items={[items[0]]}
      save={vi.fn()}
      read={readSaved}
      onSaved={() => {}}
      onClose={() => {}}
    />
  );
  await setDaily();
  const own = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(own);
  expect(own.defaultPrevented).toBe(true);
  act(() => {
    setPrivateCacheScope('47000000-0000-4000-8000-000000000002', 'owner');
    const other = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(other);
    expect(other.defaultPrevented).toBe(false);
  });
});

// Owner, 2026-12-04: a catalog may add its own number of products instead of the 1–5 draw.
describe('how many products, for several catalogs at once', () => {
  const counted = (id: string, growCount: number | null) => ({
    catalogId: id,
    name: `Catalog ${id}`,
    profile: { ...profile(id), growProducts: true, growCount },
    interval: null
  });

  it('is not offered by a server that does not say the number', () => {
    render(
      <CatalogBulkEditor items={items} save={vi.fn()} onSaved={() => {}} onClose={() => {}} />
    );
    expect(screen.queryByText(/How many products to add/)).toBeNull();
  });

  it('saves the typed number to each catalog, clamped to what a catalog holds', async () => {
    const save = vi.fn(async (id: string, _version: number, patch: CatalogUpdateProfilePatch) => {
      written.set(id, patch);
      return { ...profile(id), growProducts: true, ...patch, version: 2 };
    });
    render(
      <CatalogBulkEditor
        items={[counted('A', null), counted('B', 4)]}
        save={save}
        onSaved={() => {}}
        onClose={() => {}}
      />
    );
    await choose('1–5 new products', 'Turn on');
    await choose('How many products to add', 'My number');
    const field = screen.getByRole('textbox', { name: 'Number of products' });
    expect(screen.getByText(/^A whole number from 1 to [\d,]+\.$/u)).toBeTruthy();
    const apply = screen.getByRole('button', { name: /^Save for/ });
    // Not typed yet: nothing to save.
    expect(apply).toHaveProperty('disabled', true);
    await userEvent.type(field, '77777');
    // Outside an R2 space a catalog holds 400, so it never grows by more (owner, 2026-12-05).
    expect((field as HTMLInputElement).value).toBe('400');
    expect(screen.queryByText(/Enter a number/)).toBeNull();
    await userEvent.clear(field);
    await userEvent.type(field, '9');
    await userEvent.click(apply);
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(save.mock.calls.map(([id, , patch]) => [id, patch.growCount])).toEqual([
      ['A', 9],
      ['B', 9]
    ]);
  });

  it('puts the 1–5 draw back only where a number stood', async () => {
    const save = vi.fn(async (id: string, _version: number, patch: CatalogUpdateProfilePatch) => {
      written.set(id, patch);
      return { ...profile(id), growProducts: true, ...patch, version: 2 };
    });
    render(
      <CatalogBulkEditor
        items={[counted('A', null), counted('B', 4)]}
        save={save}
        onSaved={() => {}}
        onClose={() => {}}
      />
    );
    await choose('1–5 new products', 'Turn on');
    await choose('How many products to add', 'Random 1–5');
    await userEvent.click(screen.getByRole('button', { name: /^Save for/ }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0]!.slice(0, 3)).toEqual([
      'B',
      1,
      { growProducts: true, growCount: null }
    ]);
  });

  it('offers the number with the toggle left as it is, and sends it only to catalogs that grow', async () => {
    const save = vi.fn(async (id: string, _version: number, patch: CatalogUpdateProfilePatch) => {
      written.set(id, patch);
      return { ...profile(id), ...patch, version: 2 };
    });
    const idle = {
      ...counted('B', 4),
      profile: { ...counted('B', 4).profile, growProducts: false }
    };
    render(
      <CatalogBulkEditor
        items={[counted('A', 3), idle]}
        save={save}
        onSaved={() => {}}
        onClose={() => {}}
      />
    );
    // The toggle stays «Keep»; the number is still there to change.
    await choose('How many products to add', 'Random 1–5');
    await userEvent.click(screen.getByRole('button', { name: /^Save for/ }));
    await waitFor(() => expect(save).toHaveBeenCalled());
    expect(save.mock.calls.map(([id]) => id)).toEqual(['A']);
    expect(save.mock.calls[0]![2]).toEqual({ growCount: null });
  });

  it('says, beside each setting, what the chosen catalogs have now', () => {
    render(
      <CatalogBulkEditor
        items={[counted('A', null), counted('B', 4)]}
        save={vi.fn()}
        onSaved={() => {}}
        onClose={() => {}}
      />
    );
    const row = document.querySelector('[data-bulk-field="growProducts"] .catalog-bulk-name')!;
    expect(row.textContent).toContain('On');
  });
});

it('says a bulk save that never arrived is not saved and sends the same version again', async () => {
  let stored = profile('A');
  let offline = true;
  const save = vi.fn(async (_id: string, version: number, patch: CatalogUpdateProfilePatch) => {
    if (offline) throw new TypeError('offline');
    stored = { ...stored, ...patch, version: version + 1 };
    return stored;
  });
  render(
    <CatalogBulkEditor
      items={items.slice(0, 1)}
      save={save}
      read={async () => ({ profile: stored, interval: null })}
      onSaved={() => {}}
      onClose={() => {}}
    />
  );
  await choose('Replace video', 'Turn on');
  await userEvent.click(screen.getByRole('button', { name: /^Save for/ }));
  const retry = await screen.findByRole('button', { name: 'Retry' });
  expect(screen.getByRole('alert').textContent).toContain('Catalog A: Not saved');
  expect(screen.queryByRole('button', { name: 'Check current settings' })).toBeNull();
  offline = false;
  await userEvent.click(retry);
  await screen.findByText('Saved 1 catalogs');
  expect(save.mock.calls).toEqual([
    ['A', 1, { restitch: true }],
    ['A', 1, { restitch: true }]
  ]);
});

it('checks an unknown bulk save by itself when the connection is back', async () => {
  const save = vi.fn().mockRejectedValue(new TypeError('offline'));
  const read = vi
    .fn()
    .mockRejectedValueOnce(new TypeError('offline'))
    .mockResolvedValue({ profile: profile('A'), interval: null });
  render(
    <CatalogBulkEditor
      items={items.slice(0, 1)}
      save={save}
      read={read}
      onSaved={() => {}}
      onClose={() => {}}
    />
  );
  await choose('Replace video', 'Turn on');
  await userEvent.click(screen.getByRole('button', { name: /^Save for/ }));
  await screen.findByRole('button', { name: 'Check current settings' });
  await act(async () => {
    window.dispatchEvent(new Event('online'));
  });
  expect(await screen.findByRole('button', { name: 'Retry' })).toBeTruthy();
  expect(save).toHaveBeenCalledTimes(1);
});

it('names both switches the server turned off and gives both back', async () => {
  const on = { ...profile('A'), restitch: true, growProducts: true };
  let stored: CatalogUpdateProfile = on;
  const save = vi.fn(async (_id: string, version: number, patch: CatalogUpdateProfilePatch) => {
    stored = { ...stored, ...patch, version: version + 1 };
    // R2, several videos: products are added only with a new video.
    if (stored.restitch === false) stored = { ...stored, growProducts: false };
    return stored;
  });
  const onReceipts = vi.fn();
  render(
    <CatalogBulkEditor
      items={[{ ...items[0]!, profile: on }]}
      save={save}
      read={async () => ({ profile: stored, interval: null })}
      onSaved={() => {}}
      onClose={() => {}}
      onReceipts={onReceipts}
    />
  );
  await choose('Replace video', 'Turn off');
  await userEvent.click(screen.getByRole('button', { name: /^Save for/ }));
  expect(await screen.findByText('Saved 1 catalogs · 1–5 new products: Off')).toBeTruthy();
  expect(onReceipts).toHaveBeenLastCalledWith([
    expect.objectContaining({ catalogId: 'A', patch: { restitch: false } })
  ]);
  await userEvent.click(screen.getByRole('button', { name: 'Undo saved changes' }));
  await screen.findByText('Settings restored: 1');
  expect(save).toHaveBeenLastCalledWith('A', 2, { restitch: true, growProducts: true });
  expect(stored).toMatchObject({ restitch: true, growProducts: true });
  expect(onReceipts).toHaveBeenLastCalledWith([]);
});

/** One catalog on a server that takes a write only on its current version. */
function oneOnServer(start: CatalogUpdateProfile) {
  const server = { current: start };
  const save = vi.fn(async (_id: string, version: number, patch: CatalogUpdateProfilePatch) => {
    if (version !== server.current.version) throw new TeamApiError('STALE_RESULT', false);
    server.current = { ...server.current, ...patch, version: version + 1 };
    return server.current;
  });
  const read = vi.fn(async () => ({ profile: server.current, interval: null }));
  return { server, save, read };
}

it('saves again on the fresh settings after a conflict and leaves the other change alone', async () => {
  const { server, save, read } = oneOnServer({ ...profile('A'), refreshTexts: false, version: 2 });
  render(
    <CatalogBulkEditor
      items={items.slice(0, 1)}
      save={save}
      read={read}
      onSaved={() => {}}
      onClose={() => {}}
    />
  );
  await choose('Replace video', 'Turn on');
  await userEvent.click(screen.getByRole('button', { name: /^Save for/ }));
  await screen.findByRole('alert');
  await userEvent.click(screen.getByRole('button', { name: /^Save for/ }));
  await screen.findByText('Saved 1 catalogs');
  expect(save.mock.calls).toEqual([
    ['A', 1, { restitch: true }],
    ['A', 2, { restitch: true }]
  ]);
  expect(server.current).toMatchObject({ restitch: true, refreshTexts: false, version: 3 });
  await userEvent.click(screen.getByRole('button', { name: 'Undo saved changes' }));
  await screen.findByText('Settings restored: 1');
  expect(save.mock.calls.at(-1)).toEqual(['A', 3, { restitch: false }]);
});

it('calls a conflict saved when the catalog is already set as asked, with nothing of its own to undo', async () => {
  const { save, read } = oneOnServer({ ...profile('A'), restitch: true, version: 2 });
  render(
    <CatalogBulkEditor
      items={items.slice(0, 1)}
      save={save}
      read={read}
      onSaved={() => {}}
      onClose={() => {}}
    />
  );
  await choose('Replace video', 'Turn on');
  await userEvent.click(screen.getByRole('button', { name: /^Save for/ }));
  await screen.findByText('Saved 1 catalogs');
  expect(save).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Undo saved changes' })).toBeNull();
});

it('gives back its own write that landed after it was said to be not saved', async () => {
  const { server, save, read } = oneOnServer(profile('A'));
  save.mockRejectedValueOnce(new TypeError('offline'));
  render(
    <CatalogBulkEditor
      items={items.slice(0, 1)}
      save={save}
      read={read}
      onSaved={() => {}}
      onClose={() => {}}
    />
  );
  await choose('Replace video', 'Turn on');
  await userEvent.click(screen.getByRole('button', { name: /^Save for/ }));
  const retry = await screen.findByRole('button', { name: 'Retry' });
  server.current = { ...server.current, restitch: true, version: 2 };
  await userEvent.click(retry);
  await screen.findByText('Saved 1 catalogs');
  await userEvent.click(screen.getByRole('button', { name: 'Undo saved changes' }));
  await screen.findByText('Settings restored: 1');
  expect(server.current).toMatchObject({ restitch: false, version: 3 });
});

it('keeps the catalogs a save started with, though one of them begins to update meanwhile', async () => {
  const finish: Array<() => void> = [];
  const save = vi.fn(
    (id: string, version: number, patch: CatalogUpdateProfilePatch) =>
      new Promise<CatalogUpdateProfile>(resolve =>
        finish.push(() => resolve({ ...profile(id), ...patch, version: version + 1 }))
      )
  );
  const props = { save, onSaved: () => {}, onClose: () => {} };
  const view = render(<CatalogBulkEditor items={items} {...props} />);
  await choose('Replace video', 'Turn on');
  await userEvent.click(screen.getByRole('button', { name: /^Save for/ }));
  expect(save).toHaveBeenCalledTimes(2);
  view.rerender(
    <CatalogBulkEditor items={[items[0]!, { ...items[1]!, locked: 'running' }]} {...props} />
  );
  expect(screen.getByRole('dialog', { name: 'Edit 2 catalogs' })).toBeTruthy();
  await act(async () => finish.forEach(done => done()));
  await screen.findByText('Saved 2 catalogs');
  // Nothing is on its way any more: the one that updates is left out of the next change.
  expect(screen.getByRole('dialog', { name: 'Edit 1 catalog' })).toBeTruthy();
});

it('still checks an unknown save of a catalog that began to update', async () => {
  const save = vi.fn().mockRejectedValue(new TypeError('offline'));
  const read = vi.fn().mockRejectedValue(new TypeError('offline'));
  const props = { save, read, onSaved: () => {}, onClose: () => {} };
  const view = render(<CatalogBulkEditor items={items.slice(0, 1)} {...props} />);
  await choose('Replace video', 'Turn on');
  await userEvent.click(screen.getByRole('button', { name: /^Save for/ }));
  await screen.findByRole('alert');
  view.rerender(<CatalogBulkEditor items={[{ ...items[0]!, locked: 'running' }]} {...props} />);
  read.mockResolvedValue({
    profile: { ...profile('A'), restitch: true, version: 2 },
    interval: null
  });
  await userEvent.click(screen.getByRole('button', { name: en.catalogIconsCheck }));
  await screen.findByText('Saved 1 catalogs');
  expect(save).toHaveBeenCalledTimes(1);
});
