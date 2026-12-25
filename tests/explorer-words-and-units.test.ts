import { describe, expect, it } from 'vitest';
import { displayedSize, formatSize, formatStorage } from '../apps/web/src/format';
import { kindLabelKey } from '../apps/web/src/team/explorer/rowKinds';
import { en } from '../apps/web/src/locales/en';
import { uk } from '../apps/web/src/locales/uk';

describe('file sizes follow the language (FR-042)', () => {
  it('speaks Ukrainian units with a comma', () => {
    expect(formatSize(8, 'uk')).toBe('8 Б');
    expect(formatSize(94.1 * 1024, 'uk')).toBe('94,1 КБ');
    expect(formatSize(5.15 * 1024 * 1024, 'uk')).toBe('5,15 МБ');
    expect(formatSize(1.2 * 1024 ** 3, 'uk')).toBe('1,2 ГБ');
  });

  it('keeps English as it was', () => {
    expect(formatSize(94.1 * 1024, 'en')).toBe('94.1 KB');
    expect(formatSize(8)).toBe('8 B');
  });

  it('hands the language to the explorer helper too', () => {
    expect(displayedSize(2000, 'video/mp4', 'uk')).toBe('2 КБ');
    expect(displayedSize(2000, 'application/vnd.google-apps.sheet', 'uk')).toBeNull();
  });

  it('writes what a space holds in the gigabytes a plan is sold in', () => {
    expect(formatStorage(20_000_000_000, 'uk')).toBe('20 ГБ');
    expect(formatStorage(20_000_000_000, 'en')).toBe('20 GB');
    expect(formatStorage(46_340_000_000, 'uk')).toBe('46,3 ГБ');
    expect(displayedSize(20_000_000_000, 'video/mp4', 'uk')).toBe('20 ГБ');
  });
});

describe('"Transcript" only for what Soty transcribed (FR-043)', () => {
  it('calls a linked transcript a transcript and any other text file text', () => {
    expect(kindLabelKey({ kind: 'transcript', companionKind: 'transcript' })).toBe(
      'teamExplorerKindTranscript'
    );
    expect(kindLabelKey({ kind: 'transcript', companionKind: null })).toBe('teamExplorerKindText');
    expect(kindLabelKey({ kind: 'transcript' })).toBe('teamExplorerKindText');
    expect(kindLabelKey({ kind: 'video' })).toBe('teamExplorerKindVideo');
    expect(uk.teamExplorerKindText).toBe('Текст');
    expect(en.teamExplorerKindText).toBe('Text');
  });

  it('says "папка", never "тека", in the folder picker', () => {
    for (const key of [
      'teamFolderPickerChoose',
      'teamFolderPickerLoading',
      'teamFolderPickerFailed',
      'teamFolderPickerEmpty',
      'teamMaterialsLoading'
    ] as const) {
      expect(uk[key]).not.toMatch(/(^|\s)те(к|ку|ки|ці)(?![а-яіїє])/iu);
    }
  });
});
