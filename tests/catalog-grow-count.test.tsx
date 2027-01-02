// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../apps/web/src/lib/config', () => ({ builtForEnvironment: () => 'beta' }));
vi.mock('../apps/web/src/analytics/service', () => ({ analytics: { track: vi.fn() } }));
import {
  CatalogProfileGrowCount,
  growCountDraft,
  growCountOf,
  growLabel
} from '../apps/web/src/team/catalog-updater/CatalogGrowCount';
import { profilePatchMatches } from '../apps/web/src/team/catalog-updater/profilePatchMatches';

// Owner, 2026-12-04: next to the 1–5 draw a catalog may say its own number of new products.
const profile = (growCount?: number | null) => ({
  catalogId: 'A',
  refreshImages: true,
  refreshTexts: true,
  growProducts: true,
  ...(growCount !== undefined ? { growCount } : {}),
  randomLinkVariation: true,
  restitch: false,
  version: 1,
  updatedAt: '2026-12-04T12:00:00Z'
});
beforeEach(() => {
  localStorage.setItem('language', 'en');
});
afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('the draft of «how many products»', () => {
  it('reads a number, the draw, and an unfinished field apart', () => {
    expect(growCountOf(growCountDraft(null))).toBeNull();
    expect(growCountOf(growCountDraft(undefined))).toBeNull();
    expect(growCountOf(growCountDraft(7))).toBe(7);
    expect(growCountOf({ mode: 'exact', text: '50' })).toBe(50);
    expect(growCountOf({ mode: 'exact', text: '' })).toBeUndefined();
    expect(growCountOf({ mode: 'exact', text: '0' })).toBeUndefined();
    expect(growCountOf({ mode: 'exact', text: '51' })).toBe(51);
    expect(growCountOf({ mode: 'exact', text: '2500' })).toBe(2500);
    expect(growCountOf({ mode: 'exact', text: '2501' })).toBeUndefined();
  });

  it('names the setting by the number when there is one', () => {
    const t = (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${String(params.count)}` : key;
    expect(growLabel(t as never, null)).toBe('catalogUpdaterGrow');
    expect(growLabel(t as never, undefined)).toBe('catalogUpdaterGrow');
    expect(growLabel(t as never, 12)).toBe('catalogUpdaterGrowExact:12');
  });
});

describe('a saved number is confirmed only by the number read back', () => {
  it('treats null as a value and an older server as the draw', () => {
    const snapshot = (growCount?: number | null) => ({
      profile: profile(growCount),
      interval: null
    });
    expect(profilePatchMatches(snapshot(7), { growCount: 7 })).toBe(true);
    expect(profilePatchMatches(snapshot(7), { growCount: 8 })).toBe(false);
    expect(profilePatchMatches(snapshot(7), { growCount: null })).toBe(false);
    expect(profilePatchMatches(snapshot(null), { growCount: null })).toBe(true);
    expect(profilePatchMatches(snapshot(undefined), { growCount: null })).toBe(true);
    expect(profilePatchMatches(snapshot(undefined), { growCount: 3 })).toBe(false);
  });
});

describe("a catalog's own number, in its settings", () => {
  it('starts on the draw and offers nothing to save', () => {
    render(<CatalogProfileGrowCount value={null} disabled={false} onSave={vi.fn()} />);
    expect(screen.getByRole('radio', { name: 'Random 1–5' }).getAttribute('aria-checked')).toBe(
      'true'
    );
    expect(screen.queryByRole('textbox', { name: 'Number of products' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save settings' })).toBeNull();
  });

  it('saves the number the person types', async () => {
    const onSave = vi.fn(async () => {});
    render(<CatalogProfileGrowCount value={null} disabled={false} onSave={onSave} />);
    fireEvent.click(screen.getByRole('radio', { name: 'My number' }));
    const field = screen.getByRole('textbox', { name: 'Number of products' });
    fireEvent.change(field, { target: { value: '12' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(12));
  });

  it('clamps a number above what a catalog holds instead of refusing it (owner, 2026-12-05)', async () => {
    const onSave = vi.fn(async () => {});
    render(<CatalogProfileGrowCount value={4} disabled={false} onSave={onSave} />);
    const field = screen.getByRole('textbox', { name: 'Number of products' });
    expect((field as HTMLInputElement).value).toBe('4');
    fireEvent.change(field, { target: { value: '99' } });
    expect((field as HTMLInputElement).value).toBe('99');
    fireEvent.change(field, { target: { value: '99999' } });
    // Outside an R2 space a catalog holds 400, so it never grows by more (owner, 2026-12-05).
    expect((field as HTMLInputElement).value).toBe('400');
    expect(screen.queryByText(/Enter a number/)).toBeNull();
    expect(screen.getByText(/^A whole number from 1 to 400\./u)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.change(field, { target: { value: '0' } });
    expect((field as HTMLInputElement).value).toBe('');
    // Nothing to save, and it says which number would do.
    expect(screen.getByText('A whole number from 1 to 400.')).toBeTruthy();
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByRole('button', { name: 'Save settings' })).toHaveProperty('disabled', true);
    fireEvent.change(field, { target: { value: '' } });
    expect(screen.getByRole('button', { name: 'Save settings' })).toHaveProperty('disabled', true);
    expect(onSave).not.toHaveBeenCalled();
  });

  it('goes back to the draw as a saved choice', async () => {
    const onSave = vi.fn(async () => {});
    render(<CatalogProfileGrowCount value={9} disabled={false} onSave={onSave} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Random 1–5' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(null));
  });

  it('keeps the draft and shows why when the save fails', async () => {
    const onSave = vi.fn(async () => {
      throw Object.assign(new Error('WRONG_STATE'), { code: 'WRONG_STATE' });
    });
    render(<CatalogProfileGrowCount value={null} disabled={false} onSave={onSave} />);
    fireEvent.click(screen.getByRole('radio', { name: 'My number' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(3));
    await waitFor(() => expect(screen.getAllByRole('alert').length).toBeGreaterThan(0));
    expect(
      (screen.getByRole('textbox', { name: 'Number of products' }) as HTMLInputElement).value
    ).toBe('3');
  });
});
