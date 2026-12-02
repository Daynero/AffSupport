import { afterEach, describe, expect, it, vi } from 'vitest';

const shared = vi.hoisted(() => ({
  /** The transcript the catalog reports for a video, or none. */
  companion: null as { id: string; name: string } | null,
  /** The product catalog the catalog reports for a video, or none (022). */
  catalog: null as { id: string; name: string } | null,
  /** A second variation beside it (024, US15). */
  variations: [] as Array<{ id: string; name: string; variant: number }>,
  linked: [] as Array<{ videoId: string; companionId: string }>
}));

vi.mock('../apps/web/src/api/team', () => ({
  teamApi: {
    getTranscriptCompanion: vi.fn(async () => shared.companion),
    listProductCatalogs: vi.fn(async () => [
      ...(shared.catalog ? [{ ...shared.catalog, variant: 1 }] : []),
      ...shared.variations
    ]),
    linkTranscriptCompanion: vi.fn(async (_team: string, videoId: string, companionId: string) => {
      shared.linked.push({ videoId, companionId });
      return true;
    })
  }
}));

const {
  copyMaterialWithTail,
  renameMaterialWithTail,
  trashMaterialWithTail,
  transcriptNameFor,
  productCatalogNameFor
} = await import('../apps/web/src/team/materials/tail');

const TEAM = 'team-1';
const VIDEO = { id: 'video-1', name: 'clip.mp4', category: 'video' };

function client() {
  return {
    copyMaterial: vi.fn(async (input: { materialId: string }) => ({
      operationId: `copy:${input.materialId}`,
      state: 'succeeded' as const,
      materialId: `copy-of-${input.materialId}`,
      reused: false
    })),
    renameMaterial: vi.fn(async (input: { materialId: string; newName: string }) => ({
      operationId: `rename:${input.materialId}`,
      state: 'succeeded' as const,
      materialId: input.materialId,
      reused: false
    })),
    trashMaterial: vi.fn(async (input: { materialId: string }) => {
      return {
        operationId: `trash:${input.materialId}`,
        state: 'succeeded' as const,
        materialId: input.materialId,
        reused: false
      };
    })
  };
}

afterEach(() => {
  shared.companion = null;
  shared.catalog = null;
  shared.linked.length = 0;
  vi.clearAllMocks();
});

describe('a material and what belongs to it', () => {
  it('gives a copied video its own transcript, linked to the copy', async () => {
    // Copied rather than shared: re-transcribing the copy has to replace the
    // copy's text and leave the original's alone.
    shared.companion = { id: 'txt-1', name: 'clip.txt' };
    const api = client();

    const result = await copyMaterialWithTail({
      teamId: TEAM,
      material: VIDEO,
      destinationFolderId: 'folder-2',
      client: api
    });

    expect(result.materialId).toBe('copy-of-video-1');
    expect(api.copyMaterial.mock.calls.map(([input]) => input.materialId)).toEqual([
      'video-1',
      'txt-1'
    ]);
    expect(shared.linked).toEqual([{ videoId: 'copy-of-video-1', companionId: 'copy-of-txt-1' }]);
  });

  it('copies a file with no tail without asking for one', async () => {
    const api = client();
    await copyMaterialWithTail({
      teamId: TEAM,
      material: { id: 'pic-1', name: 'shot.png', category: 'image' },
      destinationFolderId: null,
      client: api
    });
    expect(api.copyMaterial).toHaveBeenCalledTimes(1);
    expect(shared.linked).toEqual([]);
  });

  it('keeps the video copied when its transcript could not be', async () => {
    // The video is the thing that was asked for; a missing text is visible and
    // one click from being made again.
    shared.companion = { id: 'txt-1', name: 'clip.txt' };
    const api = client();
    api.copyMaterial.mockImplementationOnce(async () => ({
      operationId: 'copy:video-1',
      state: 'succeeded' as const,
      materialId: 'copy-of-video-1',
      reused: false
    }));
    api.copyMaterial.mockImplementationOnce(async () => {
      throw new Error('NAME_CONFLICT');
    });

    await expect(
      copyMaterialWithTail({
        teamId: TEAM,
        material: VIDEO,
        destinationFolderId: null,
        client: api
      })
    ).resolves.toMatchObject({ materialId: 'copy-of-video-1' });
    expect(shared.linked).toEqual([]);
  });

  it('renames the transcript after the video', async () => {
    shared.companion = { id: 'txt-1', name: 'clip.txt' };
    const api = client();

    await renameMaterialWithTail({
      teamId: TEAM,
      material: VIDEO,
      newName: 'final cut.mp4',
      client: api
    });

    expect(api.renameMaterial.mock.calls[1]![0]).toMatchObject({
      materialId: 'txt-1',
      newName: 'final cut.txt'
    });
    expect(transcriptNameFor('final cut.mp4')).toBe('final cut.txt');
  });

  it('trashes the transcript with the video, without asking', async () => {
    // 012 asked first, in case the text was shared. It never is.
    shared.companion = { id: 'txt-1', name: 'clip.txt' };
    const api = client();

    await trashMaterialWithTail({ teamId: TEAM, material: VIDEO, client: api });

    expect(api.trashMaterial.mock.calls.map(([input]) => input.materialId)).toEqual([
      'video-1',
      'txt-1'
    ]);
  });

  describe('the product catalog (022)', () => {
    it('renames the catalog after the video, beside its transcript', async () => {
      shared.companion = { id: 'txt-1', name: 'clip.txt' };
      shared.catalog = { id: 'sheet-1', name: 'clip catalog' };
      const api = client();

      await renameMaterialWithTail({
        teamId: TEAM,
        material: VIDEO,
        newName: 'final cut.mp4',
        client: api
      });

      expect(
        api.renameMaterial.mock.calls.map(([input]) => [input.materialId, input.newName])
      ).toEqual([
        ['video-1', 'final cut.mp4'],
        ['txt-1', 'final cut.txt'],
        ['sheet-1', 'final cut_v1_catalog']
      ]);
      expect(productCatalogNameFor('clip.final.mp4', 2)).toBe('clip.final_v2_catalog');
    });

    it('renames every variation with its own number (024, US15)', async () => {
      shared.companion = null;
      shared.catalog = { id: 'sheet-1', name: 'clip_v1_catalog' };
      shared.variations = [{ id: 'sheet-3', name: 'clip_v3_catalog', variant: 3 }];
      const api = client();

      await renameMaterialWithTail({
        teamId: TEAM,
        material: VIDEO,
        newName: 'IN 40.mp4',
        client: api
      });

      expect(api.renameMaterial.mock.calls.map(([input]) => input.newName)).toEqual([
        'IN 40.mp4',
        'IN 40_v1_catalog',
        'IN 40_v3_catalog'
      ]);
      shared.variations = [];
    });

    it('trashes the catalog with the video', async () => {
      shared.companion = { id: 'txt-1', name: 'clip.txt' };
      shared.catalog = { id: 'sheet-1', name: 'clip catalog' };
      const api = client();

      await trashMaterialWithTail({ teamId: TEAM, material: VIDEO, client: api });

      expect(api.trashMaterial.mock.calls.map(([input]) => input.materialId)).toEqual([
        'video-1',
        'txt-1',
        'sheet-1'
      ]);
    });

    it('leaves the catalog behind when the video is copied', async () => {
      // Every row of a catalog links to one video file; a copied sheet would describe the original.
      shared.catalog = { id: 'sheet-1', name: 'clip catalog' };
      const api = client();

      await copyMaterialWithTail({
        teamId: TEAM,
        material: VIDEO,
        destinationFolderId: 'folder-2',
        client: api
      });

      expect(api.copyMaterial.mock.calls.map(([input]) => input.materialId)).toEqual(['video-1']);
    });
  });
});

it('checks the retained owner after tail lookup before dispatching the primary write', async () => {
  const api = client();
  const owner = {
    options: vi.fn(() => {
      throw new Error('PERMISSION_DENIED');
    })
  };
  await expect(
    trashMaterialWithTail({ teamId: TEAM, material: VIDEO, client: api, owner })
  ).rejects.toThrow('PERMISSION_DENIED');
  expect(api.trashMaterial).not.toHaveBeenCalled();
});

it('stops companion dispatch when the original owner retires after primary success', async () => {
  shared.companion = { id: 'txt-1', name: 'clip.txt' };
  const api = client();
  let active = true;
  const owner = {
    options: () => {
      if (!active) throw new Error('PERMISSION_DENIED');
      return { expectedActorId: 'original' };
    }
  };
  api.trashMaterial.mockImplementationOnce(async () => {
    active = false;
    return { operationId: 'op', state: 'succeeded', materialId: VIDEO.id, reused: false };
  });
  await expect(
    trashMaterialWithTail({ teamId: TEAM, material: VIDEO, client: api, owner })
  ).rejects.toThrow('PERMISSION_DENIED');
  expect(api.trashMaterial).toHaveBeenCalledOnce();
  expect(api.trashMaterial).toHaveBeenCalledWith(
    expect.objectContaining({ expectedActorId: 'original' })
  );
});

it.each(['pending', 'running', 'failed', 'canceled', 'malformed'])(
  'does not trash companions without a confirmed primary receipt: %s',
  async state => {
    shared.companion = { id: 'txt-1', name: 'clip.txt' };
    shared.catalog = { id: 'sheet-1', name: 'clip catalog' };
    const api = client();
    api.trashMaterial.mockResolvedValueOnce(
      (state === 'malformed'
        ? undefined
        : { operationId: 'trash:video-1', state, materialId: 'video-1', reused: false }) as never
    );
    await expect(
      trashMaterialWithTail({ teamId: TEAM, material: VIDEO, client: api })
    ).rejects.toMatchObject({
      message: state === 'malformed' ? 'INVALID_RESPONSE' : 'PROCESS_RESULT_UNCERTAIN'
    });
    expect(api.trashMaterial).toHaveBeenCalledOnce();
  }
);
