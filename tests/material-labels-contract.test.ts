import { describe, expect, it } from 'vitest';
import {
  decodeCatalogSearchResponse,
  isTeamFolderNode,
  isTeamLabelScope,
  isTeamMaterialRow,
  normalizeCatalogSearchRequest,
  parseTeamMaterialLabelsResult,
  parseTeamTaskLabel
} from '@video-compressor/shared';

/** Material tags: what the browser accepts from the server and sends to it. */

const TEAM = '11111111-1111-4111-8111-111111111111';
const LABEL = '22222222-2222-4222-8222-222222222222';

const item = {
  id: 'm1',
  teamId: TEAM,
  name: 'clip.mp4',
  kind: 'file',
  category: 'video',
  mimeType: 'video/mp4',
  fileExtension: 'mp4',
  classificationVersion: 1,
  classificationSource: 'mime',
  sizeBytes: 1,
  modifiedAt: null,
  geo: null,
  language: null,
  offer: null,
  tags: [],
  labels: [LABEL],
  transcriptIngestState: 'not_applicable',
  transcriptTruncated: false,
  previewState: 'ready',
  matchedIn: 'tags',
  lineage: { hasSource: false, hasDerivatives: false, isVersion: false }
};

const response = (extra: Record<string, unknown> = {}) => ({
  items: [item],
  total: 1,
  activeFilters: {},
  facets: {},
  catalogFreshness: { state: 'ready', lastSyncedAt: null },
  ...extra
});

const row = {
  id: 'm1',
  teamId: TEAM,
  name: 'clip.mp4',
  category: 'video',
  mimeType: 'video/mp4',
  fileExtension: 'mp4',
  sizeBytes: 1,
  kind: 'video',
  driveFileId: 'd1',
  parentFolderId: null,
  modifiedAt: null,
  driveVersion: null,
  previewState: 'ready',
  thumbnailReady: false
};

describe('material tag contracts', () => {
  it('knows the third set, so a material tag is not read as a task tag', () => {
    expect(isTeamLabelScope('material')).toBe(true);
    expect(
      parseTeamTaskLabel({
        id: LABEL,
        team_id: TEAM,
        scope: 'material',
        name: 'Rare',
        color: 'red',
        usage_count: 3,
        created_at: 'now',
        updated_at: 'now'
      })
    ).toMatchObject({ scope: 'material', taskCount: 3 });
  });

  it('reads search rows and the tag counts, with or without them', () => {
    const decoded = decodeCatalogSearchResponse(
      response({ labelFacets: [{ value: LABEL, count: 1 }] }),
      TEAM
    );
    expect(decoded?.items[0]?.labels).toEqual([LABEL]);
    expect(decoded?.items[0]?.matchedIn).toBe('tags');
    expect(decoded?.facets.label).toEqual([{ value: LABEL, count: 1 }]);
    expect(decodeCatalogSearchResponse(response(), TEAM)?.facets.label).toBeUndefined();
    expect(
      decodeCatalogSearchResponse(response({ labelFacets: [{ value: LABEL }] }), TEAM)
    ).toBeNull();
    expect(
      decodeCatalogSearchResponse(response({ items: [{ ...item, labels: [1] }] }), TEAM)
    ).toBeNull();
  });

  it('sends the tag filter only when it narrows, and only tag ids', () => {
    expect(normalizeCatalogSearchRequest({})?.filters).not.toHaveProperty('label');
    expect(
      normalizeCatalogSearchRequest({ filters: { label: [LABEL, LABEL.toUpperCase()] } })?.filters
        .label
    ).toEqual([LABEL]);
    expect(normalizeCatalogSearchRequest({ filters: { label: ['rare'] } })).toBeNull();
  });

  it('accepts list rows with tags and refuses a broken list', () => {
    expect(isTeamMaterialRow(row)).toBe(true);
    expect(isTeamMaterialRow({ ...row, labels: [LABEL] })).toBe(true);
    expect(isTeamMaterialRow({ ...row, labels: LABEL })).toBe(false);
    const node = {
      id: 'f',
      driveFileId: 'd',
      parentFolderId: null,
      selectionId: null,
      name: 'F',
      indexedAt: null,
      childFolderCount: 0,
      childFileCount: 0,
      thumbnailReadyCount: 0
    };
    expect(isTeamFolderNode({ ...node, labels: [LABEL] })).toBe(true);
    expect(isTeamFolderNode({ ...node, labels: [null] })).toBe(false);
  });

  it('reads what a tagging call answers', () => {
    const answer = { materials: [{ id: 'm1', labels: [LABEL] }], skipped: [] };
    expect(parseTeamMaterialLabelsResult(answer)).toEqual(answer);
    expect(parseTeamMaterialLabelsResult({ materials: [{ id: 'm1' }], skipped: [] })).toBeNull();
    expect(parseTeamMaterialLabelsResult(null)).toBeNull();
  });
});
