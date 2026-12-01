import { describe, expect, it } from 'vitest';
import {
  CAMPAIGN_NAME_FIELDS,
  isLaunchNameTemplate,
  productCatalogName,
  renderLaunchName
} from '../packages/shared/src/team/launches/name-template';
import { launchCampaignName } from '../packages/shared/src/team/launches/naming';
import { launchNamingPreview, launchPreview } from '../packages/shared/src/team/launches/preview';
import { launchConfig, launchSources } from './fixtures/launches';

describe('launch name templates', () => {
  it('keeps literal spacing and drops redundant separators around missing fields', () => {
    const parts: string[] = [];
    const result = renderLaunchName(
      [
        { kind: 'separator', text: '-' },
        { kind: 'text', text: 'Prefix  ' },
        { kind: 'separator', text: '| ' },
        { kind: 'field', field: 'offer' },
        { kind: 'separator', text: '_ ' },
        { kind: 'field', field: 'creative' },
        { kind: 'separator', text: '-' }
      ],
      { creative: 'Video' },
      100,
      (index, value) => {
        parts[index] = value;
      }
    );
    expect(parts.join('')).toBe(result.name);
    expect(result).toEqual({ name: 'Prefix  | Video', truncated: false });
  });

  it('truncates at a whole grapheme boundary', () => {
    const result = renderLaunchName([{ kind: 'text', text: 'A 👩🏽‍💻 B' }], {}, 5);
    expect(result).toEqual({ name: 'A', truncated: true });
  });
});

it('drops a separator when truncation removes the following value', () => {
  const result = renderLaunchName(
    [
      { kind: 'text', text: '  A' },
      { kind: 'separator', text: ' | ' },
      { kind: 'text', text: '👩🏽‍💻' }
    ],
    {},
    4
  );
  expect(result).toEqual({ name: 'A', truncated: true });
});

describe('default catalog names', () => {
  it('keeps the existing output for one or several creatives', () => {
    expect(productCatalogName('clip.final.mp4', 2)).toBe('clip.final_v2_catalog');
    expect(productCatalogName('IN 40.mp4', 1, 3)).toBe('IN 40+3_v1_catalog');
    expect(productCatalogName('.mp4', 2)).toBe('.mp4_v2_catalog');
  });
});

it('formats date and budget blocks independently', () => {
  expect(
    renderLaunchName(
      [
        { kind: 'field', field: 'date', format: 'DD.MM.YYYY' },
        { kind: 'separator', text: ' / ' },
        { kind: 'field', field: 'budget', format: 'usd' }
      ],
      { date: '2026-11-30', budget: '12.5' },
      100
    )
  ).toEqual({ name: '30.11.2026 / $12.5', truncated: false });
});

it('rejects unknown fields and formats outside their supported fields', () => {
  expect(isLaunchNameTemplate([{ kind: 'field', field: 'unknown' }], CAMPAIGN_NAME_FIELDS)).toBe(
    false
  );
  expect(
    isLaunchNameTemplate([{ kind: 'field', field: 'offer', format: 'usd' }], CAMPAIGN_NAME_FIELDS)
  ).toBe(false);
  expect(
    isLaunchNameTemplate([{ kind: 'field', field: 'date', format: 'DD/MM' }], CAMPAIGN_NAME_FIELDS)
  ).toBe(true);
});

it('keeps the legacy default campaign format byte for byte', () => {
  expect(
    launchCampaignName(launchConfig({ method: 'catalog', advantagePlus: true }), launchSources, {
      ordinal: 1,
      budget: 10,
      adStart: 1,
      adEnd: 3
    })
  ).toBe('[g1-892-v5-c] ProCaps TR $10 m45+ adv+ 13/10 #1(1-3)');
});

it('uses the same campaign template renderer in launch preview', () => {
  const result = launchPreview(launchConfig(), launchSources, 'Reserved', {
    blocks: [
      { kind: 'field', field: 'catalogName' },
      { kind: 'separator', text: ' | ' },
      { kind: 'field', field: 'ordinal' }
    ],
    maxLength: 80
  });
  expect(result.ok && result.value.campaigns.map(campaign => campaign.name)).toEqual([
    'Reserved | 1',
    'Reserved | 2',
    'Reserved | 3'
  ]);
});

it('only includes the catalog marker for catalog launches', () => {
  const template = {
    blocks: [
      { kind: 'field' as const, field: 'creative' as const },
      { kind: 'field' as const, field: 'catalogMark' as const }
    ],
    maxLength: 80
  };
  for (const method of ['catalog', 'other'] as const) {
    const config = launchConfig({ method });
    const result = launchPreview(config, launchSources, undefined, template);
    expect(launchNamingPreview(config, launchSources, template.blocks)).toEqual(
      result.ok && result.value.campaigns
    );
  }
  const catalog = launchPreview(
    launchConfig({ method: 'catalog' }),
    launchSources,
    'Reserved',
    template
  );
  const direct = launchPreview(
    launchConfig({ method: 'other' }),
    launchSources,
    undefined,
    template
  );
  expect(catalog.ok && catalog.value.campaigns[0]?.name).toBe('v5-c');
  expect(direct.ok && direct.value.campaigns[0]?.name).toBe('v5');
});
