// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { pastedLinks, spreadLinks } from '../apps/web/src/team/launches/QuickCatalogs';
import {
  readQuickCatalogSettings,
  rememberQuickCatalogSettings
} from '../apps/web/src/team/launches/quickCatalogMemory';

const video = {
  method: 'catalog' as const,
  creativeKind: 'video' as const,
  materialId: '11111111-1111-4111-8111-111111111111',
  creativeAlias: 'TR 1',
  creatives: [
    {
      materialId: '11111111-1111-4111-8111-111111111111',
      alias: 'TR 1',
      copies: 100,
      pinned: null
    }
  ]
};
const other = {
  ...video,
  materialId: '22222222-2222-4222-8222-222222222222',
  creativeAlias: 'TR 2',
  creatives: [
    { ...video.creatives[0]!, materialId: '22222222-2222-4222-8222-222222222222', alias: 'TR 2' }
  ]
};
const empty = { method: 'catalog' as const };
const row = (id: string, sourceLink: string, config: object) => ({ id, sourceLink, config });

describe('a pasted column of links', () => {
  it('reads the addresses of a table paste and nothing else', () => {
    expect(pastedLinks('Offer A\thttps://a.example/1\r\nhttps://a.example/2\n\n')).toEqual([
      'https://a.example/1',
      'https://a.example/2'
    ]);
    expect(pastedLinks('just words')).toEqual([]);
  });

  it('makes one catalog a link from one chosen video', () => {
    const rows = spreadLinks([row('a', '', video)], 'a', ['https://1', 'https://2', 'https://3']);
    expect(rows.map(value => value.sourceLink)).toEqual(['https://1', 'https://2', 'https://3']);
    expect(rows.every(value => value.config === video)).toBe(true);
    expect(new Set(rows.map(value => value.id)).size).toBe(3);
  });

  it('fills the rows waiting for a link and never writes over one that has it', () => {
    const rows = spreadLinks(
      [
        row('a', '', video),
        row('b', '', other),
        row('c', '', empty),
        row('d', 'https://kept', other)
      ],
      'a',
      ['https://1', 'https://2', 'https://3', 'https://4']
    );
    expect(rows.map(value => value.sourceLink)).toEqual([
      'https://1',
      'https://2',
      'https://3',
      'https://4',
      'https://kept'
    ]);
    expect(rows[1]!.config).toBe(other);
    expect(rows[2]!.config).toBe(video);
  });

  it('stops at a hundred rows', () => {
    const links = Array.from({ length: 130 }, (_, index) => `https://${index}`);
    expect(spreadLinks([row('a', '', video)], 'a', links)).toHaveLength(100);
  });
});

describe('the settings of the last sent batch', () => {
  const settings = {
    productCount: 2000,
    restitch: true,
    variationCount: 5,
    duration: { finalDurationMode: 'random-30-40' as const, customFinalDurationSeconds: 2700 }
  };
  const defaults = {
    productCount: 100,
    restitchEnabled: false,
    finalDurationMode: 'random-30-40' as const,
    customFinalDurationSeconds: null
  };
  beforeEach(() => localStorage.clear());

  it('come back for the same space and person', () => {
    rememberQuickCatalogSettings('team', 'actor', defaults, settings);
    expect(readQuickCatalogSettings('team', 'actor', defaults)).toEqual(settings);
    expect(readQuickCatalogSettings('team', 'someone', defaults)).toEqual({});
  });

  it('keep only what was set by hand, so the rest follows the space', () => {
    rememberQuickCatalogSettings('team', 'actor', defaults, { productCount: 2000 });
    expect(readQuickCatalogSettings('team', 'actor', defaults)).toEqual({ productCount: 2000 });
    rememberQuickCatalogSettings('team', 'actor', defaults, {});
    expect(readQuickCatalogSettings('team', 'actor', defaults)).toEqual({});
  });

  it('give way when the lead changes the space defaults afterwards', () => {
    rememberQuickCatalogSettings('team', 'actor', defaults, settings);
    for (const changed of [
      { ...defaults, productCount: 300 },
      { ...defaults, restitchEnabled: true },
      { ...defaults, finalDurationMode: 'custom' as const, customFinalDurationSeconds: 600 }
    ])
      expect(readQuickCatalogSettings('team', 'actor', changed)).toEqual({});
  });
});
