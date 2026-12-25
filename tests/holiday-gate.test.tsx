// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../apps/web/src/analytics/service', () => ({
  analytics: { track: vi.fn() }
}));

import { analytics } from '../apps/web/src/analytics/service';
import type * as Gate from '../apps/web/src/lib/holiday-gate';

// The suite's setup hides the season from every other test; this file reads the real calendar.
const { holidayOn, holidayWanted } = await vi.importActual<typeof Gate>(
  '../apps/web/src/lib/holiday-gate'
);
import { useHolidayEnabled } from '../apps/web/src/lib/holiday-switch';

const here = path.dirname(fileURLToPath(import.meta.url));
const web = path.join(here, '../apps/web/src');

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.clearAllMocks();
});

describe('holiday season', () => {
  it('opens on St Nicholas day and closes after the old New Year, across the year end', () => {
    expect(holidayOn(new Date(2026, 11, 5))).toBeNull();
    expect(holidayOn(new Date(2026, 11, 6))).toBe('winter');
    expect(holidayOn(new Date(2026, 11, 25))).toBe('winter');
    expect(holidayOn(new Date(2027, 0, 1))).toBe('winter');
    expect(holidayOn(new Date(2027, 0, 14))).toBe('winter');
    expect(holidayOn(new Date(2027, 0, 15))).toBeNull();
    expect(holidayOn(new Date(2027, 6, 1))).toBeNull();
  });
});

describe('the switch', () => {
  it('is on until this browser turns it off, and says so to other tabs and analytics', () => {
    expect(holidayWanted()).toBe(true);
    const { result } = renderHook(() => useHolidayEnabled());
    const other = renderHook(() => useHolidayEnabled());

    act(() => result.current.setEnabled(false));
    expect(localStorage.getItem('holiday-decorations')).toBe('off');
    expect(result.current.enabled).toBe(false);
    expect(other.result.current.enabled).toBe(false);
    expect(other.result.current.active).toBeNull();
    expect(analytics.track).toHaveBeenCalledWith('setting_changed', {
      setting_name: 'holiday_theme',
      setting_value: 'off',
      flow_step: 'holiday_theme'
    });

    act(() => result.current.setEnabled(true));
    expect(localStorage.getItem('holiday-decorations')).toBeNull();
    expect(other.result.current.enabled).toBe(true);
  });

  it('follows a change made in another tab', () => {
    const { result } = renderHook(() => useHolidayEnabled());
    act(() => {
      localStorage.setItem('holiday-decorations', 'off');
      window.dispatchEvent(new StorageEvent('storage', { key: 'holiday-decorations' }));
    });
    expect(result.current.enabled).toBe(false);
  });
});

describe('what ships with the page', () => {
  it('keeps the look out of the starting chunks: the signed-in shell reaches it only through lazy()', () => {
    const root = readFileSync(path.join(web, 'ProtectedSoty.tsx'), 'utf8');
    expect(readFileSync(path.join(web, 'Root.tsx'), 'utf8')).not.toMatch(/holiday/i);
    expect(root).toMatch(/lazy\(\(\) =>[^;]*import\('\.\/holiday\/HolidayLayer'\)/);
    expect(root).not.toMatch(/from '\.\/holiday\//);
    const gate = readFileSync(path.join(web, 'lib/holiday-gate.ts'), 'utf8');
    expect(gate).not.toMatch(/from '\.\.\/holiday\//);
    expect(gate).not.toMatch(/\.css'/);
    expect(gate).not.toMatch(/from '\.\.\/analytics/);
  });

  it('draws every rule only under the holiday mark, so switching off removes the look', () => {
    const sheet = readFileSync(path.join(web, 'styles/holiday-winter.css'), 'utf8');
    const selectors = sheet
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/@keyframes[^{]+\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '')
      .match(/[^{}]+(?=\{)/g)!
      .flatMap(group => group.split(/,(?![^(]*\))/))
      .map(selector => selector.trim())
      .filter(selector => selector && !selector.startsWith('@media'));
    for (const selector of selectors) {
      expect(selector, selector).toMatch(
        /^(:root\[data-holiday='winter'\]|:root\.holiday-paused|\.holiday-snow)/
      );
    }
  });
});
