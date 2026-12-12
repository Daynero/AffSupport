import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { GoogleDriveClient } from '../supabase/functions/_shared/drive';
import { providerFile, listingPages } from './fixtures/catalog-sync';

function client(payload: unknown) {
  return new GoogleDriveClient(
    'test-token-long-enough',
    vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(payload), { status: 200 }))
  );
}

describe('Drive listing coverage', () => {
  it.each([{ id: 'file-1' }, providerFile({ id: 'different-file' })])(
    'does not turn present but invalid change metadata into a deletion',
    async file => {
      await expect(
        client({
          changes: [{ fileId: 'file-1', removed: false, file }],
          newStartPageToken: 'next'
        }).listChanges({ pageToken: 'before' })
      ).rejects.toMatchObject({ code: 'INVALID_RESPONSE', retryable: true });
    }
  );

  it('retains genuine removed and omitted-file change semantics', async () => {
    const result = await client({
      changes: [
        { fileId: 'removed', removed: true },
        { fileId: 'unavailable', removed: false }
      ],
      newStartPageToken: 'next'
    }).listChanges({ pageToken: 'before' });
    expect(result.changes).toEqual([
      { fileId: 'removed', removed: true, file: null },
      { fileId: 'unavailable', removed: false, file: null }
    ]);
  });
  it('captures an opaque bootstrap token in the selected Drive before recovery scanning', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(JSON.stringify({ startPageToken: 'opaque/not-a-number' }), { status: 200 })
      );
    const drive = new GoogleDriveClient('test-token-long-enough', fetcher);
    expect(await drive.getStartPageToken('shared-drive')).toBe('opaque/not-a-number');
    const [request] = fetcher.mock.calls[0]!;
    expect(request).toBeInstanceOf(URL);
    if (!(request instanceof URL)) throw new Error('Expected a provider URL');
    expect(request.pathname).toBe('/drive/v3/changes/startPageToken');
    expect(request.searchParams.get('driveId')).toBe('shared-drive');
    expect(request.searchParams.get('supportsAllDrives')).toBe('true');
  });
  it.each([{}, { startPageToken: 1 }, { startPageToken: '' }])(
    'rejects an unusable bootstrap position',
    async payload => {
      await expect(client(payload).getStartPageToken(null)).rejects.toThrow('INVALID_RESPONSE');
    }
  );
  it.each([{ id: '' }, { name: '' }, { name: 'n'.repeat(1025) }, { parents: [''] }])(
    'counts metadata that catalog storage would discard as incomplete',
    async malformed => {
      const result = await client({ files: [providerFile(malformed)] }).listChildren({
        parentId: 'root'
      });
      expect(result).toMatchObject({ files: [], invalidEntries: 1, complete: false });
    }
  );
  it('carries the same coverage diagnostics in folder-only listings', async () => {
    const result = await client({
      files: [providerFile(), { id: 'invalid' }],
      incompleteSearch: true
    }).listFolders({ parentId: 'root' });
    expect(result).toMatchObject({ invalidEntries: 1, incompleteSearch: true, complete: false });
  });
  it('reports malformed entries without losing readable siblings', async () => {
    const result = await client({ files: [providerFile(), { id: 'unreadable' }] }).listChildren({
      parentId: 'root'
    });
    expect(result.files).toHaveLength(1);
    expect(result).toMatchObject({ invalidEntries: 1, incompleteSearch: false, complete: false });
  });
  it('never mistakes incompleteSearch for a complete empty directory', async () => {
    const result = await client({ files: [], incompleteSearch: true }).listChildren({
      parentId: 'root'
    });
    expect(result).toMatchObject({ files: [], incompleteSearch: true, complete: false });
  });
  it('accepts a legitimately empty complete directory', async () => {
    expect(await client({ files: [] }).listChildren({ parentId: 'root' })).toMatchObject({
      complete: true,
      invalidEntries: 0,
      nextPageToken: null
    });
  });
  it('reads a folder’s names alone, a thousand a page (production 2026-12-04)', async () => {
    const pages = [
      {
        files: [
          { id: 'a', name: "O'Brien.mp4" },
          { id: 'b', name: 'clip.mp4' }
        ],
        nextPageToken: 'p2'
      },
      { files: [{ id: 'c', name: 'clip (2).mp4' }, { id: '', name: 'nameless' }, { name: 'x' }] }
    ];
    const read = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => new Response(JSON.stringify(pages.shift()), { status: 200 }));
    const drive = new GoogleDriveClient('test-token-long-enough', read);
    const first = await drive.listChildNames({ parentId: "it's", namePrefix: "O'B" });
    expect(first).toEqual({
      files: [
        { id: 'a', name: "O'Brien.mp4" },
        { id: 'b', name: 'clip.mp4' }
      ],
      nextPageToken: 'p2',
      incompleteSearch: false,
      invalidEntries: 0
    });
    const second = await drive.listChildNames({ parentId: 'root', pageToken: 'p2', driveId: 'd' });
    expect(second).toMatchObject({ nextPageToken: null, invalidEntries: 2 });
    const [url] = read.mock.calls[0]! as [URL];
    // Full metadata makes Drive return fewer than asked; two fields keep the page whole.
    expect(url.searchParams.get('fields')).toBe('nextPageToken,incompleteSearch,files(id,name)');
    expect(url.searchParams.get('pageSize')).toBe('1000');
    expect(url.searchParams.get('q')).toBe(
      "'it\\'s' in parents and trashed = false and name contains 'O\\'B'"
    );
    const [paged] = read.mock.calls[1]! as [URL];
    expect(paged.searchParams.get('pageToken')).toBe('p2');
    expect(paged.searchParams.get('driveId')).toBe('d');
    await expect(
      client({ files: [], nextPageToken: '' }).listChildNames({ parentId: 'root' })
    ).rejects.toThrow('INVALID_RESPONSE');
  });
  it('plans a name from the names-only listing', () => {
    const source = readFileSync(
      new URL('../supabase/functions/drive-ops/index.ts', import.meta.url),
      'utf8'
    );
    const plan = source.slice(source.indexOf('async function nameCandidates('));
    expect(plan.slice(0, plan.indexOf('\n}\n'))).toContain('client.listChildNames(');
  });
  it('distinguishes a valid page from completed pagination', async () => {
    const pages = listingPages(201);
    const read = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => new Response(JSON.stringify(pages.shift()), { status: 200 }));
    const drive = new GoogleDriveClient('test-token-long-enough', read);
    let pageToken: string | null = null;
    let count = 0;
    do {
      const page = await drive.listChildren({ parentId: 'root', pageToken });
      count += page.files.length;
      expect(page.complete).toBe(page.nextPageToken === null);
      pageToken = page.nextPageToken;
    } while (pageToken);
    expect(count).toBe(201);
  });
  it.each([
    { files: [], nextPageToken: 12 },
    { files: [], nextPageToken: '' },
    { files: [], incompleteSearch: 'false' }
  ])('rejects malformed pagination/coverage flags', async payload => {
    await expect(client(payload).listChildren({ parentId: 'root' })).rejects.toThrow(
      'INVALID_RESPONSE'
    );
  });
  it.each([
    { changes: [], nextPageToken: 0 },
    { changes: [], nextPageToken: '' },
    { changes: [], newStartPageToken: 0 },
    { changes: [], newStartPageToken: '' }
  ])('rejects malformed change cursor fields before checkpointing', async payload => {
    await expect(client(payload).listChanges({ pageToken: 'position' })).rejects.toThrow(
      'INVALID_RESPONSE'
    );
  });
});
