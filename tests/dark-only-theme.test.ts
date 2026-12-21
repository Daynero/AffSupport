// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

/*
 * The product is dark only. The inline bootstrap in index.html commits the theme before the
 * first frame; a stored `light`, a stored nonsense value and a light system all end the same.
 */
const html = readFileSync(path.resolve(process.cwd(), 'apps/web/index.html'), 'utf8');
const bootstrap = /<body>\s*<script>([\s\S]*?)<\/script>/u.exec(html)![1]!;

function boot(stored: string | null, systemLight: boolean) {
  localStorage.clear();
  if (stored !== null) localStorage.setItem('theme', stored);
  window.matchMedia = ((query: string) => ({
    matches: systemLight && query.includes('light'),
    media: query,
    addEventListener() {},
    removeEventListener() {}
  })) as unknown as typeof window.matchMedia;
  document.head.innerHTML = '<meta name="theme-color" content="#000000">';
  delete document.documentElement.dataset.theme;
  document.documentElement.style.colorScheme = '';
  new Function(bootstrap)();
}

afterEach(() => localStorage.clear());

describe('dark only', () => {
  it.each([
    ['a stored light', 'light', false],
    ['a stored nonsense value', 'sepia', false],
    ['nothing stored under a light system', null, true],
    ['nothing stored, dark system', null, false]
  ])('commits dark for %s and leaves storage alone', (_name, stored, systemLight) => {
    boot(stored, systemLight);
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.documentElement.style.colorScheme).toBe('dark');
    expect(localStorage.getItem('theme')).toBe(stored);
  });

  it('declares one dark theme-color and no light variant', () => {
    expect(html.match(/name="theme-color"/gu)).toHaveLength(1);
    expect(html).toMatch(/name="theme-color" content="#120e1f"/u);
    expect(html).not.toMatch(/prefers-color-scheme/u);
  });
});
