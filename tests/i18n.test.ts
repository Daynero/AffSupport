import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  detectLanguage,
  selectedCountKey,
  translate,
  type TranslationKey
} from '../apps/web/src/i18n';
import { folderCopy } from '../apps/web/src/team/space-folder/folder-copy';
import { translationKeys } from './support/translation-keys';

const teamSourceDirectory = join(dirname(fileURLToPath(import.meta.url)), '../apps/web/src/team');

async function teamUiSourceFiles(directory = teamSourceDirectory): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = await Promise.all(
    entries.map(entry => {
      const path = join(directory, entry.name);
      return entry.isDirectory()
        ? teamUiSourceFiles(path)
        : Promise.resolve(/\.tsx?$/.test(entry.name) ? [path] : []);
    })
  );
  return files.flat();
}

function placeholders(value: string): string[] {
  return [...value.matchAll(/\{([A-Za-z0-9_]+)\}/g)].map(match => match[1]).sort();
}

describe('language selection and dictionaries', () => {
  it('uses a saved choice before browser languages', () => {
    expect(detectLanguage('en', ['uk-UA'])).toBe('en');
    expect(detectLanguage('uk', ['en-US'])).toBe('uk');
  });

  it('defaults Ukrainian browsers to Ukrainian and others to English', () => {
    expect(detectLanguage(null, ['uk-UA', 'en'])).toBe('uk');
    expect(detectLanguage(null, ['de-DE'])).toBe('en');
    // The product's readers: a Russian-language browser gets Ukrainian, not English.
    expect(detectLanguage(null, ['ru-RU', 'en-US'])).toBe('uk');
    expect(detectLanguage(null, ['ru'])).toBe('uk');
    expect(detectLanguage('en', ['ru-RU'])).toBe('en');
    expect(detectLanguage(null, ['rue', 'ukx'])).toBe('en');
  });

  it('contains English and Ukrainian text for every UI key', () => {
    expect(translationKeys.length).toBeGreaterThan(100);
    for (const key of translationKeys) {
      expect(translate('en', key).trim()).not.toBe('');
      expect(translate('uk', key).trim()).not.toBe('');
    }
  });

  // Compiles the team UI's keys against the dictionaries: ~4 s on an idle machine, so the 5 s
  // default fails it under load (next:quick, 2026-12-09 and 12-10).
  it('compile-checks and renders every translation key used by the team UI', async () => {
    const declaredTeamKeys = new Set<string>(translationKeys.filter(key => key.startsWith('team')));
    const usedTeamKeys = new Set<string>();
    for (const path of await teamUiSourceFiles()) {
      const source = await readFile(path, 'utf8');
      for (const match of source.matchAll(/\bt\(\s*['"](team[A-Za-z0-9_]+)['"]/g)) {
        usedTeamKeys.add(match[1]);
      }
    }

    expect(usedTeamKeys.size).toBeGreaterThan(100);
    for (const key of usedTeamKeys) {
      expect(declaredTeamKeys.has(key), `missing team key: ${key}`).toBe(true);
      const checkedKey = key as TranslationKey;
      const english = translate('en', checkedKey);
      const ukrainian = translate('uk', checkedKey);
      expect(english.trim(), `empty English copy: ${key}`).not.toBe('');
      expect(ukrainian.trim(), `empty Ukrainian copy: ${key}`).not.toBe('');
      expect(placeholders(ukrainian), `placeholder drift: ${key}`).toEqual(placeholders(english));
    }
  }, 20_000);

  // They stand in the window's own chunk (`folder-copy.ts`), under keys that the compiler knows.
  it("keeps the words of a space's folder in English/Ukrainian parity", () => {
    const ukrainian = Object.entries<string>(folderCopy('uk'));
    const english: Record<string, string> = folderCopy('en');
    expect(ukrainian.length).toBeGreaterThan(80);
    for (const [key, words] of ukrainian) {
      expect(words.trim(), `empty Ukrainian copy: ${key}`).not.toBe('');
      expect(english[key]?.trim(), `empty English copy: ${key}`).toBeTruthy();
      expect(placeholders(words), `placeholder drift: ${key}`).toEqual(placeholders(english[key]!));
    }
  });

  it('keeps every shared-landings and previewer-interop key in English/Ukrainian parity', () => {
    const keys = translationKeys.filter(
      key =>
        key.startsWith('teamLanding') ||
        key.startsWith('teamLandings') ||
        key.startsWith('landingGalleryTeam')
    );
    // 011 folded the landings gallery into the explorer; its tile copy left with it.
    expect(keys.length).toBeGreaterThan(15);
    for (const key of keys) {
      const english = translate('en', key);
      const ukrainian = translate('uk', key);
      expect(english.trim(), `empty English copy: ${key}`).not.toBe('');
      expect(ukrainian.trim(), `empty Ukrainian copy: ${key}`).not.toBe('');
      expect(placeholders(ukrainian), `placeholder drift: ${key}`).toEqual(placeholders(english));
    }
  });

  it('keeps every Creative Library and task key in English/Ukrainian parity', () => {
    const keys = translationKeys.filter(
      key => key.startsWith('creativeLibrary') || key.startsWith('teamTask')
    );
    expect(keys.length).toBeGreaterThan(60);
    for (const key of keys) {
      const english = translate('en', key);
      const ukrainian = translate('uk', key);
      expect(english.trim(), `empty English copy: ${key}`).not.toBe('');
      expect(ukrainian.trim(), `empty Ukrainian copy: ${key}`).not.toBe('');
      expect(placeholders(ukrainian), `placeholder drift: ${key}`).toEqual(placeholders(english));
    }
  });

  it('offers explicit Mac and Windows installation choices', () => {
    expect(translate('en', 'macAppleSilicon')).toBe('Mac (Apple Silicon)');
    expect(translate('uk', 'macAppleSilicon')).toBe('Mac (Apple Silicon)');
    expect(translate('en', 'windows')).toBe('Windows');
    // Windows is always a download; the install window only adds a calm note about SmartScreen.
    expect(translate('uk', 'installWindowsShort')).toContain('Докладніше');
    expect(
      translate('uk', 'installWindowsShort') + translate('uk', 'installWindowsUnsigned')
    ).not.toMatch(/небезпеч|вірус|ризик|недоступн/iu);
  });

  it('formats timer/status/tooltip text in both languages', () => {
    for (const key of [
      'statusProcessing',
      'ongoingTimer',
      'frameRateTooltip',
      'dropTitle'
    ] as const) {
      expect(translate('en', key)).not.toBe(translate('uk', key));
    }
    expect(translate('uk', 'ongoingTimer', { time: '00:01:24' })).toBe('Триває 00:01:24');
    expect(translate('en', 'ongoingTimer', { time: '00:01:24' })).toBe('Running 00:01:24');
  });

  it('uses predictable localized selection plurals', () => {
    expect(selectedCountKey('en', 1)).toBe('selectedOne');
    expect(selectedCountKey('en', 2)).toBe('selectedMany');
    expect(selectedCountKey('uk', 21)).toBe('selectedOne');
    expect(selectedCountKey('uk', 11)).toBe('selectedMany');
  });
});
