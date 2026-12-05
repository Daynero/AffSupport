/* eslint-disable @typescript-eslint/ban-ts-comment */
// @ts-nocheck
import { describe, expect, it, vi } from 'vitest';
import type { DriveFileMetadata } from '../supabase/functions/_shared/drive.js';
import { GoogleDriveClient, proveLiveAncestry } from '../supabase/functions/_shared/drive.js';
import { TeamFunctionError } from '../supabase/functions/_shared/errors.js';
import {
  createProductCatalog,
  parseCreateProductCatalogRequest,
  type CatalogDrive,
  type ExistingCatalog,
  type ProductCatalogDeps
} from '../supabase/functions/drive-ops/product-catalog.js';

/**
 * Feature 022: the order `POST /drive-ops/product-catalog/create` works in.
 *
 * What matters is what is left behind. Every refusal must come before a file exists; every
 * failure after one must put it in the trash; a lost race must show the winner rather than make
 * a second sheet. Drive and the database are replaced by recording fakes so each of those can be
 * asserted as "this call happened, that one never did".
 */

const TEAM = '22000000-0000-4000-8000-000000000001';
const VIDEO = '22000000-0000-4000-8000-000000000002';
const OLD_SHEET = '22000000-0000-4000-8000-000000000003';
const NEW_SHEET = '22000000-0000-4000-8000-000000000004';
const ACTOR = '22000000-0000-4000-8000-000000000005';
const COPY = '22000000-0000-4000-8000-000000000006';
const RESTITCH_OPERATION = '22000000-0000-4000-8000-000000000007';

const settings = {
  title: 'Polo',
  description: 'Knit',
  imageLink: 'https://img.example.test/a.png',
  priceMin: 10,
  priceMax: 10
};

function metadata(overrides: Partial<DriveFileMetadata> = {}): DriveFileMetadata {
  return {
    id: 'drive-video',
    name: 'clip.mp4',
    mimeType: 'video/mp4',
    parents: ['folder'],
    trashed: false,
    driveId: null,
    resourceKey: null,
    shortcutTargetId: null,
    shortcutTargetResourceKey: null,
    capabilities: {
      canDownload: true,
      canListChildren: false,
      canAddChildren: true,
      canRename: true,
      canMoveItemWithinDrive: true,
      canMoveItemOutOfDrive: true,
      canModifyContent: true,
      canShare: true,
      canTrash: true,
      canUntrash: true
    },
    size: 10,
    modifiedAt: null,
    version: '1',
    checksum: null,
    webViewLink: null,
    thumbnailLink: null,
    appProperties: {},
    ...overrides
  };
}

const body = (overrides: Record<string, unknown> = {}) => ({
  teamId: TEAM,
  videoMaterialId: VIDEO,
  sourceLink: 'https://offer.example.test/?sub=1',
  productCount: 3,
  replacesMaterialId: null,
  idempotencyKey: 'catalog:0001-attempt',
  ...overrides
});

const existing: ExistingCatalog = {
  materialId: OLD_SHEET,
  name: 'clip catalog',
  variant: 1,
  sheetUrl: 'https://docs.google.com/spreadsheets/d/old/edit',
  sourceLink: 'https://offer.example.test/?sub=0',
  productCount: 100,
  createdAt: '2026-09-15T00:00:00.000Z'
};

function setup(
  options: {
    category?: string;
    settings?: typeof settings | null;
    live?: ExistingCatalog | null;
    catalogs?: ExistingCatalog[];
    next?: number;
    videoPublic?: boolean;
    canShare?: boolean;
    editAllowed?: boolean;
    reused?: { state: 'succeeded' | 'running' };
    link?: Awaited<ReturnType<ProductCatalogDeps['link']>>;
    failAt?: 'create' | 'share-sheet' | 'finalize' | 'link';
    texts?: Array<{ title: string; description: string }>;
    images?: Array<{ driveFileId: string; resourceKey: string | null }>;
  } = {}
) {
  const sheetId = 'drive-sheet';
  const anyone = new Map<string, Array<{ id: string; role: string }>>([
    ['drive-video', options.videoPublic ? [{ id: 'p', role: 'reader' }] : []],
    [sheetId, []]
  ]);
  const drive = {
    listAnyonePermissions: vi.fn(async (fileId: string) => anyone.get(fileId) ?? []),
    createAnyoneReaderPermission: vi.fn(async (fileId: string) => {
      if (options.failAt === 'share-sheet' && fileId === sheetId) {
        throw new TeamFunctionError('PERMISSION_DENIED');
      }
      anyone.set(fileId, [{ id: 'new', role: 'reader' }]);
      return { id: 'new', role: 'reader' as const };
    }),
    createConvertedFile: vi.fn(async (input: { name: string; bytes: Uint8Array }) => {
      if (options.failAt === 'create') throw new TeamFunctionError('DRIVE_UNAVAILABLE');
      return metadata({
        id: sheetId,
        name: input.name,
        mimeType: 'application/vnd.google-apps.spreadsheet',
        webViewLink: 'https://docs.google.com/spreadsheets/d/drive-sheet/edit?usp=drivesdk',
        size: 4096
      });
    }),
    updateFileMetadata: vi.fn(async () => metadata())
  };
  const deps: ProductCatalogDeps = {
    loadVideo: vi.fn(async ({ permission }) => {
      if (permission === 'edit' && options.editAllowed === false) {
        throw new TeamFunctionError('PERMISSION_DENIED');
      }
      return {
        id: VIDEO,
        name: 'clip.mp4',
        category: options.category ?? 'video',
        driveFileId: 'drive-video',
        resourceKey: null,
        parentFolderId: 'folder',
        credentialId: 'cred'
      };
    }),
    resolveRestitchedVideo: vi.fn(async () => ({
      id: COPY,
      name: 'clip restitched.mp4',
      category: 'video',
      driveFileId: 'drive-copy',
      resourceKey: null,
      parentFolderId: 'folder',
      credentialId: 'cred'
    })),
    readSettings: vi.fn(async () => (options.settings === undefined ? settings : options.settings)),
    // No pools in these fixtures: every row repeats the settings, as before pools (024).
    drawTexts: vi.fn(async () => options.texts ?? []),
    drawImages: vi.fn(async () => options.images ?? []),
    readLiveCatalogs: vi.fn(async () => options.catalogs ?? (options.live ? [options.live] : [])),
    nextVariant: vi.fn(async () => options.next ?? 1),
    driveFor: vi.fn(async () => drive as unknown as CatalogDrive),
    proveVideo: vi.fn(async video =>
      metadata({
        id: video.id === COPY ? 'drive-copy' : 'drive-video',
        capabilities: { ...metadata().capabilities, canShare: options.canShare ?? true }
      })
    ),
    destination: vi.fn(async () => ({
      materialId: null,
      live: metadata({ id: 'folder', mimeType: 'application/vnd.google-apps.folder' })
    })),
    planName: vi.fn(async ({ name }) => ({ name, reservationKey: name })),
    startOperation: vi.fn(async () => ({
      operationId: 'op',
      state: options.reused?.state ?? ('pending' as const),
      reused: Boolean(options.reused)
    })),
    bindIntent: vi.fn(async () => undefined),
    markRunning: vi.fn(async () => undefined),
    failOperation: vi.fn(async () => undefined),
    finalize: vi.fn(async () => {
      if (options.failAt === 'finalize') throw new TeamFunctionError('WRONG_STATE');
      return { materialId: NEW_SHEET };
    }),
    link: vi.fn(async () => {
      if (options.failAt === 'link') throw new TeamFunctionError('INVALID_RESPONSE');
      return options.link ?? { linked: true as const, retired: [] };
    }),
    log: vi.fn()
  };
  return { deps, drive };
}

async function refusal(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return error as TeamFunctionError;
  }
  throw new Error('expected a refusal');
}

it('refuses a stale indexed parent before publishing a catalog into the old folder', async () => {
  const f = setup();
  vi.mocked(f.deps.proveVideo).mockResolvedValue(metadata({ parents: ['moved-folder'] }));
  await expect(createProductCatalog(f.deps, body(), ACTOR)).rejects.toMatchObject({
    code: 'SOURCE_CHANGED'
  });
  expect(f.deps.destination).not.toHaveBeenCalled();
  expect(f.deps.drawTexts).not.toHaveBeenCalled();
  expect(f.deps.drawImages).not.toHaveBeenCalled();
  expect(f.drive.createAnyoneReaderPermission).not.toHaveBeenCalled();
  expect(f.drive.createConvertedFile).not.toHaveBeenCalled();
});

it('requests live parents from Google and retains them through the real ancestry proof', async () => {
  const request = vi.fn(async input => {
    const url = new URL(String(input));
    expect(url.searchParams.get('fields')?.split(',')).toContain('parents');
    return Response.json({
      id: 'video-drive',
      name: 'video.mp4',
      mimeType: 'video/mp4',
      parents: ['root-folder'],
      trashed: false,
      capabilities: {}
    });
  });
  const client = new GoogleDriveClient('synthetic-access-token', request as typeof fetch);
  const live = await proveLiveAncestry({
    client,
    fileId: 'video-drive',
    rootFolderId: 'root-folder'
  });
  expect(live.parents).toEqual(['root-folder']);
  expect(request).toHaveBeenCalledTimes(1);
});

it.each(['image/png', 'application/vnd.google-apps.folder'])(
  'refuses an indexed video whose proven live category is now %s',
  async mimeType => {
    const f = setup();
    const request = vi.fn(async input => {
      const fields = new URL(String(input)).searchParams.get('fields')?.split(',');
      expect(fields).toEqual(expect.arrayContaining(['name', 'mimeType', 'parents']));
      return Response.json({
        id: 'drive-video',
        name: 'clip.mp4',
        mimeType,
        parents: ['folder'],
        trashed: false,
        capabilities: { canShare: true }
      });
    });
    const client = new GoogleDriveClient('synthetic-access-token', request as typeof fetch);
    vi.mocked(f.deps.proveVideo).mockImplementation(async () =>
      proveLiveAncestry({ client, fileId: 'drive-video', rootFolderId: 'folder' })
    );
    await expect(createProductCatalog(f.deps, body(), ACTOR)).rejects.toMatchObject({
      code: 'SOURCE_CHANGED'
    });
    expect(f.deps.destination).not.toHaveBeenCalled();
    expect(f.deps.drawTexts).not.toHaveBeenCalled();
    expect(f.deps.drawImages).not.toHaveBeenCalled();
    expect(f.drive.createAnyoneReaderPermission).not.toHaveBeenCalled();
    expect(f.drive.createConvertedFile).not.toHaveBeenCalled();
  }
);

it.each(['video/mp4', 'application/octet-stream', 'application/x-unrecognized'])(
  'retains supported live video classification for %s',
  async mimeType => {
    const f = setup();
    vi.mocked(f.deps.proveVideo).mockResolvedValue(metadata({ name: 'CLIP.MP4', mimeType }));
    await expect(createProductCatalog(f.deps, body(), ACTOR)).resolves.toMatchObject({
      outcome: 'created'
    });
    expect(f.drive.createConvertedFile).toHaveBeenCalledTimes(1);
  }
);

it('also refuses a re-stitched copy whose live file became an image', async () => {
  const f = setup();
  vi.mocked(f.deps.proveVideo).mockImplementation(async video =>
    metadata({
      id: video.id === COPY ? 'drive-copy' : 'drive-video',
      mimeType: video.id === COPY ? 'image/png' : 'video/mp4'
    })
  );
  await expect(
    createProductCatalog(f.deps, body({ restitchOperationId: RESTITCH_OPERATION }), ACTOR)
  ).rejects.toMatchObject({ code: 'SOURCE_CHANGED' });
  expect(f.deps.drawTexts).not.toHaveBeenCalled();
  expect(f.deps.drawImages).not.toHaveBeenCalled();
  expect(f.drive.createAnyoneReaderPermission).not.toHaveBeenCalled();
  expect(f.drive.createConvertedFile).not.toHaveBeenCalled();
});

it('allows the selected source again once its indexed parent catches up', async () => {
  const f = setup();
  vi.mocked(f.deps.proveVideo).mockResolvedValue(metadata({ parents: ['moved-folder'] }));
  await expect(createProductCatalog(f.deps, body(), ACTOR)).rejects.toMatchObject({
    code: 'SOURCE_CHANGED'
  });
  const original = await f.deps.loadVideo({
    teamId: TEAM,
    videoId: VIDEO,
    actorId: ACTOR,
    permission: 'view'
  });
  vi.mocked(f.deps.loadVideo).mockResolvedValue({ ...original, parentFolderId: 'moved-folder' });
  vi.mocked(f.deps.destination).mockResolvedValue({
    materialId: null,
    live: metadata({ id: 'moved-folder', mimeType: 'application/vnd.google-apps.folder' })
  });
  await expect(createProductCatalog(f.deps, body(), ACTOR)).resolves.toMatchObject({
    outcome: 'created'
  });
  expect(f.drive.createConvertedFile).toHaveBeenCalledTimes(1);
  expect(f.drive.createConvertedFile).toHaveBeenCalledWith(
    expect.objectContaining({ parentId: 'moved-folder' })
  );
});

describe('reading the request', () => {
  it('defaults link variation on and accepts an explicit opt-out', () => {
    expect(parseCreateProductCatalogRequest(body()).randomLinkVariation).toBe(true);
    expect(
      parseCreateProductCatalogRequest(body({ randomLinkVariation: false })).randomLinkVariation
    ).toBe(false);
    expect(() =>
      parseCreateProductCatalogRequest(body({ randomLinkVariation: 'false' }))
    ).toThrow();
  });
  it.each([
    [{ sourceLink: '   ' }, 'link'],
    [{ productCount: 0 }, 'count'],
    [{ productCount: 2_501 }, 'count'],
    [{ productCount: 2.5 }, 'count'],
    [{ productCount: '3' }, 'count']
  ])('refuses %j naming the field', async (patch, field) => {
    const error = await refusal(
      Promise.resolve().then(() => parseCreateProductCatalogRequest(body(patch)))
    );
    expect(error.code).toBe('INVALID_INPUT');
    expect(error.details).toEqual({ field });
  });

  it('refuses a field it does not know and a malformed id', async () => {
    expect(
      (
        await refusal(
          Promise.resolve().then(() => parseCreateProductCatalogRequest(body({ extra: 1 })))
        )
      ).code
    ).toBe('INVALID_INPUT');
    expect(
      (
        await refusal(
          Promise.resolve().then(() =>
            parseCreateProductCatalogRequest(body({ videoMaterialId: 'x' }))
          )
        )
      ).code
    ).toBe('INVALID_INPUT');
  });
});

describe('refusals leave nothing behind', () => {
  it('refuses an empty link before touching Drive', async () => {
    const { deps, drive } = setup();
    const error = await refusal(createProductCatalog(deps, body({ sourceLink: ' ' }), ACTOR));
    expect(error.details).toEqual({ field: 'link' });
    expect(deps.loadVideo).not.toHaveBeenCalled();
    expect(drive.createConvertedFile).not.toHaveBeenCalled();
  });

  it('refuses a material that is not a video', async () => {
    const { deps, drive } = setup({ category: 'image' });
    const error = await refusal(createProductCatalog(deps, body(), ACTOR));
    expect(error.code).toBe('WRONG_STATE');
    expect(error.details).toEqual({ reason: 'not_a_video' });
    expect(drive.createConvertedFile).not.toHaveBeenCalled();
  });

  it('refuses a space without catalog settings', async () => {
    const { deps, drive } = setup({ settings: null });
    const error = await refusal(createProductCatalog(deps, body(), ACTOR));
    expect(error.details).toEqual({ reason: 'settings_missing' });
    expect(deps.driveFor).not.toHaveBeenCalled();
    expect(drive.createConvertedFile).not.toHaveBeenCalled();
  });

  it('refuses a video Drive will not share, before any sheet exists', async () => {
    const { deps, drive } = setup({ canShare: false });
    const error = await refusal(createProductCatalog(deps, body(), ACTOR));
    expect(error.code).toBe('SHARE_NOT_ALLOWED');
    expect(drive.createAnyoneReaderPermission).not.toHaveBeenCalled();
    expect(drive.createConvertedFile).not.toHaveBeenCalled();
    expect(deps.startOperation).not.toHaveBeenCalled();
  });

  it('asks for edit on the video only when it has to open it', async () => {
    const shut = setup({ editAllowed: false });
    expect((await refusal(createProductCatalog(shut.deps, body(), ACTOR))).code).toBe(
      'PERMISSION_DENIED'
    );
    expect(shut.drive.createConvertedFile).not.toHaveBeenCalled();

    const open = setup({ editAllowed: false, videoPublic: true });
    const result = await createProductCatalog(open.deps, body(), ACTOR);
    expect(result.outcome).toBe('created');
    expect(result.videoShared).toBe(false);
  });
});

describe('making a catalog', () => {
  it('builds the sheet with the completed re-stitch while keeping the original video as its companion', async () => {
    const { deps, drive } = setup();
    const result = await createProductCatalog(
      deps,
      body({ restitchOperationId: RESTITCH_OPERATION }),
      ACTOR
    );
    expect(result.outcome).toBe('created');
    expect(deps.resolveRestitchedVideo).toHaveBeenCalledWith({
      teamId: TEAM,
      videoId: VIDEO,
      actorId: ACTOR,
      operationId: RESTITCH_OPERATION
    });
    expect(drive.createAnyoneReaderPermission).toHaveBeenCalledWith('drive-copy');
    expect(deps.link).toHaveBeenCalledWith(
      expect.objectContaining({
        videoId: VIDEO,
        record: expect.objectContaining({
          videoLink: expect.stringContaining('/drive-video/'),
          currentVideoLink: expect.stringContaining('/drive-copy/'),
          restitchMaterialId: COPY,
          restitchOperationId: RESTITCH_OPERATION
        })
      })
    );
  });

  it('gives each row its own drawn text, picture and a price in the range (024)', async () => {
    const { deps, drive } = setup({
      settings: {
        title: null,
        description: null,
        imageLink: null,
        priceMin: 9,
        priceMax: 30
      } as never,
      texts: [
        { title: 'Aurelia Linen Midi Dress', description: 'Soft and light.' },
        { title: 'Nova Cotton Oversized Tee', description: 'Made for warm days.' },
        { title: 'Vera Denim Wide Leg Jeans', description: 'Holds its shape.' }
      ],
      images: [
        // 024 US27: the owner names a picture for what it shows, and the row follows it.
        { driveFileId: 'img-1', resourceKey: null, name: 'tshirt_white_01.jpg' },
        { driveFileId: 'img-2', resourceKey: 'rk', name: 'midi-dress_ivory_01.jpg' },
        { driveFileId: 'img-3', resourceKey: null, name: 'IMG_2031.png' }
      ]
    });
    await createProductCatalog(deps, body(), ACTOR);
    // The pictures are opened by link, or Meta cannot fetch them.
    expect(drive.createAnyoneReaderPermission).toHaveBeenCalledWith('img-2');
    const record = vi.mocked(deps.link).mock.calls[0]![0].record;
    const rows = (record.settingsSnapshot as { rows: Array<Record<string, unknown>> }).rows;
    // Paired with the pictures rather than taken in turn: the tee picture takes the tee name,
    // the dress picture the dress name, and the unnamed file whatever is left.
    expect(rows.map(row => row.title)).toEqual([
      'Nova Cotton Oversized Tee',
      'Aurelia Linen Midi Dress',
      'Vera Denim Wide Leg Jeans'
    ]);
    expect(rows.map(row => row.pictureName)).toEqual([
      'tshirt_white_01.jpg',
      'midi-dress_ivory_01.jpg',
      'IMG_2031.png'
    ]);
    expect(rows[1]!.imageLink).toBe(
      'https://drive.google.com/uc?export=view&id=img-2&resourcekey=rk'
    );
    for (const row of rows) {
      expect(row.price).toBeGreaterThanOrEqual(9);
      expect(row.price).toBeLessThanOrEqual(30);
    }
    // 024 US21: what the name already says, the row says too — and one brand covers the catalog.
    expect(rows[1]).toMatchObject({
      material: 'linen',
      gender: 'female',
      googleCategory: 'Apparel & Accessories > Clothing > Dresses',
      fbCategory: 'Clothing & Accessories > Clothing > Dresses',
      tags: ['midi-dress', expect.any(String)]
    });
    // The tee's row takes the colour its picture is named for, since its own name gives none.
    expect(rows[0]).toMatchObject({ material: 'cotton', color: 'white' });
    expect(rows[2]).toMatchObject({
      material: 'denim',
      googleCategory: 'Apparel & Accessories > Clothing > Pants'
    });
    expect(new Set(rows.map(row => row.brand)).size).toBe(1);
    for (const row of rows) expect(row.salePrice as number).toBeLessThan(row.price as number);
  });

  it('refuses when neither a pool nor the settings give a row its name', async () => {
    const { deps } = setup({
      settings: {
        title: null,
        description: null,
        imageLink: 'https://img.example.test/a.png',
        priceMin: 9,
        priceMax: 30
      } as never
    });
    await expect(createProductCatalog(deps, body(), ACTOR)).rejects.toMatchObject({
      code: 'WRONG_STATE'
    });
  });

  it('shares the video, uploads one converted workbook, shares it and links it', async () => {
    const { deps, drive } = setup();
    const result = await createProductCatalog(deps, body(), ACTOR);

    expect(result).toMatchObject({
      outcome: 'created',
      videoShared: true,
      catalog: {
        materialId: NEW_SHEET,
        name: 'clip_v1_catalog',
        sheetUrl: 'https://docs.google.com/spreadsheets/d/drive-sheet/edit?usp=drivesdk',
        productCount: 3,
        variant: 1
      }
    });
    expect(drive.createConvertedFile).toHaveBeenCalledTimes(1);
    const upload = drive.createConvertedFile.mock.calls[0]![0] as unknown as {
      name: string;
      parentId: string;
      targetMimeType: string;
      sourceMimeType: string;
    };
    expect(upload).toMatchObject({
      name: 'clip_v1_catalog',
      parentId: 'folder',
      targetMimeType: 'application/vnd.google-apps.spreadsheet',
      sourceMimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    });
    expect(drive.createAnyoneReaderPermission).toHaveBeenCalledWith('drive-video');
    expect(drive.createAnyoneReaderPermission).toHaveBeenCalledWith('drive-sheet');
    expect(deps.link).toHaveBeenCalledWith(
      expect.objectContaining({
        companionId: NEW_SHEET,
        replaces: null,
        record: expect.objectContaining({
          productCount: 3,
          videoLink: 'https://drive.google.com/file/d/drive-video/view?usp=sharing',
          settingsSnapshot: expect.objectContaining({
            title: 'Polo',
            description: 'Knit',
            price: 10,
            imageLink: 'https://img.example.test/a.png',
            rows: expect.arrayContaining([
              expect.objectContaining({
                title: 'Polo',
                description: 'Knit',
                price: 10,
                imageLink: 'https://img.example.test/a.png',
                // 024 US21: the details the row was planned with travel with it, for every update after.
                brand: expect.any(String),
                color: expect.any(String),
                size: expect.any(String),
                salePrice: expect.any(Number)
              })
            ])
          }),
          createdBy: ACTOR,
          variant: 1
        })
      })
    );
    expect(drive.updateFileMetadata).not.toHaveBeenCalled();
    // Drive sizes a native spreadsheet once it exists; the intent carries what Drive reported.
    expect(deps.bindIntent).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'clip_v1_catalog', sizeBytes: 4096 })
    );
  });

  it('makes a catalog of 2 500 products, the most one may hold (owner, 2026-12-05)', async () => {
    const { deps, drive } = setup();
    const result = await createProductCatalog(deps, body({ productCount: 2_500 }), ACTOR);
    expect(result).toMatchObject({ outcome: 'created', catalog: { productCount: 2_500 } });
    expect(drive.createConvertedFile).toHaveBeenCalledTimes(1);
  });

  it('makes a new variation beside the catalog that exists, named with its number (024)', async () => {
    const { deps, drive } = setup({ live: existing, next: 2 });
    const result = await createProductCatalog(
      deps,
      body({ sourceLink: 'https://offer.example.test/?sub=2' }),
      ACTOR
    );
    expect(result).toMatchObject({
      outcome: 'created',
      catalog: { name: 'clip_v2_catalog', variant: 2 }
    });
    expect(drive.createConvertedFile).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'clip_v2_catalog' })
    );
    expect(deps.link).toHaveBeenCalledWith(
      expect.objectContaining({ replaces: null, record: expect.objectContaining({ variant: 2 }) })
    );
  });

  it('trashes its own sheet and shows the winner when it loses the race', async () => {
    const { deps, drive } = setup({ link: { linked: false, reason: 'EXISTS', existing } });
    const result = await createProductCatalog(deps, body(), ACTOR);
    expect(result.outcome).toBe('existing');
    expect(result.catalog).toEqual(existing);
    expect(drive.updateFileMetadata).toHaveBeenCalledWith(
      expect.objectContaining({ fileId: 'drive-sheet', trashed: true })
    );
  });

  it.each(['share-sheet', 'finalize', 'link'] as const)(
    'rolls the sheet back when %s fails after it was created',
    async failAt => {
      const { deps, drive } = setup({ failAt });
      await refusal(createProductCatalog(deps, body(), ACTOR));
      expect(drive.updateFileMetadata).toHaveBeenCalledWith(
        expect.objectContaining({ fileId: 'drive-sheet', trashed: true })
      );
      expect(deps.failOperation).toHaveBeenCalledWith('op', expect.anything());
    }
  );

  it('marks the operation failed when the upload itself fails, with nothing to trash', async () => {
    const { deps, drive } = setup({ failAt: 'create' });
    expect((await refusal(createProductCatalog(deps, body(), ACTOR))).code).toBe(
      'DRIVE_UNAVAILABLE'
    );
    expect(drive.updateFileMetadata).not.toHaveBeenCalled();
    expect(deps.failOperation).toHaveBeenCalledTimes(1);
  });

  it('does not upload twice for a confirmation that arrives twice', async () => {
    const finished = setup({ reused: { state: 'succeeded' } });
    vi.mocked(finished.deps.readLiveCatalogs)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ ...existing, materialId: NEW_SHEET }]);
    const result = await createProductCatalog(finished.deps, body(), ACTOR);
    expect(result.catalog.materialId).toBe(NEW_SHEET);
    expect(finished.drive.createConvertedFile).not.toHaveBeenCalled();

    const inFlight = setup({ reused: { state: 'running' } });
    const error = await refusal(createProductCatalog(inFlight.deps, body(), ACTOR));
    expect(error.code).toBe('WRONG_STATE');
    expect(inFlight.drive.createConvertedFile).not.toHaveBeenCalled();
  });
});

describe('re-creating a catalog', () => {
  it('replaces one variation, keeps its number, and trashes the retired file', async () => {
    const { deps, drive } = setup({
      catalogs: [
        { ...existing, driveFileId: 'drive-old' },
        { ...existing, materialId: NEW_SHEET, name: 'clip_v2_catalog', variant: 2 }
      ],
      link: { linked: true, retired: [{ driveFileId: 'drive-old', resourceKey: null }] }
    });
    const result = await createProductCatalog(
      deps,
      body({ replacesMaterialId: OLD_SHEET, productCount: 5 }),
      ACTOR
    );
    expect(result.outcome).toBe('recreated');
    // A catalog from before variations is variation 1, and its successor says so.
    expect(result.catalog).toMatchObject({ name: 'clip_v1_catalog', variant: 1 });
    expect(deps.nextVariant).not.toHaveBeenCalled();
    expect(deps.link).toHaveBeenCalledWith(expect.objectContaining({ replaces: OLD_SHEET }));
    // The successor keeps the name: the sheet it retires is no conflict.
    expect(deps.planName).toHaveBeenCalledWith(
      expect.objectContaining({ replacingDriveFileId: 'drive-old' })
    );
    expect(drive.updateFileMetadata).toHaveBeenCalledWith(
      expect.objectContaining({ fileId: 'drive-old', trashed: true })
    );
  });

  it('shows the newer catalog when the one it meant to replace is already gone', async () => {
    const newer = { ...existing, materialId: NEW_SHEET };
    const { deps, drive } = setup({ live: newer });
    const result = await createProductCatalog(deps, body({ replacesMaterialId: OLD_SHEET }), ACTOR);
    expect(result).toEqual({ outcome: 'existing', catalog: newer, videoShared: false });
    expect(drive.createConvertedFile).not.toHaveBeenCalled();
  });
});
describe('100-product catalog sharing', () => {
  it.each([false, true])('shares concurrently before publishing (recreate=%s)', async recreate => {
    const images = Array.from({ length: 100 }, (_, index) => ({
      driveFileId: `image-${index}`,
      resourceKey: null
    }));
    const { deps, drive } = setup({
      images,
      videoPublic: true,
      ...(recreate ? { live: existing } : {})
    });
    const original = drive.listAnyonePermissions.getMockImplementation()!;
    let active = 0;
    let peak = 0;
    const checked = new Set<string>();
    drive.listAnyonePermissions.mockImplementation(async id => {
      if (!id.startsWith('image-')) return original(id);
      active += 1;
      peak = Math.max(peak, active);
      await Promise.resolve();
      const result = await original(id);
      if (result.length) checked.add(id);
      active -= 1;
      return result;
    });
    const convert = drive.createConvertedFile.getMockImplementation()!;
    drive.createConvertedFile.mockImplementation(async input => {
      expect(checked.size).toBe(100);
      expect(active).toBe(0);
      return convert(input);
    });
    const result = await createProductCatalog(
      deps,
      body({ productCount: 100, replacesMaterialId: recreate ? OLD_SHEET : null }),
      ACTOR
    );
    expect(result.outcome).toBe(recreate ? 'recreated' : 'created');
    expect(peak).toBe(8);
    expect(drive.createConvertedFile).toHaveBeenCalledOnce();
    expect(deps.link.mock.calls[0][0].record.settingsSnapshot.rows).toHaveLength(100);
    expect(deps.finalize).toHaveBeenCalledOnce();
  });

  it('does not create a sheet when any image sharing fails', async () => {
    const { deps, drive } = setup({
      videoPublic: true,
      images: Array.from({ length: 100 }, (_, index) => ({
        driveFileId: `image-${index}`,
        resourceKey: null
      }))
    });
    const original = drive.listAnyonePermissions.getMockImplementation()!;
    drive.listAnyonePermissions.mockImplementation(async id => {
      if (id === 'image-0') throw new TeamFunctionError('RATE_LIMITED');
      return original(id);
    });
    await expect(
      createProductCatalog(deps, body({ productCount: 100 }), ACTOR)
    ).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    expect(drive.createConvertedFile).not.toHaveBeenCalled();
    expect(deps.startOperation).not.toHaveBeenCalled();
    expect(deps.finalize).not.toHaveBeenCalled();
    expect(deps.link).not.toHaveBeenCalled();
  });
});
// @ts-nocheck — handler fixtures cover legacy catalog payloads as well.

it('resolves a Launch URL from the reserved collision-safe name before writing any catalog rows', async () => {
  const { deps } = setup({ next: 27 });
  deps.planName.mockResolvedValue({ name: 'clip_v27_catalog (2)', reservationKey: 'reserved-27' });
  deps.resolveSourceLink = vi.fn(
    async name => `https://offer.example.test/?sub1=${encodeURIComponent(name)}`
  );
  await createProductCatalog(deps, body(), ACTOR);
  expect(deps.resolveSourceLink).toHaveBeenCalledWith('clip_v27_catalog (2)');
  expect(deps.link).toHaveBeenCalledWith(
    expect.objectContaining({
      record: expect.objectContaining({
        sourceLink: 'https://offer.example.test/?sub1=clip_v27_catalog%20(2)'
      })
    })
  );
  expect(deps.resolveSourceLink.mock.invocationCallOrder[0]).toBeLessThan(
    deps.startOperation.mock.invocationCallOrder[0]
  );
});
it('refuses a failed catalog SUB binding before catalog creation', async () => {
  const { deps, drive } = setup();
  deps.resolveSourceLink = vi.fn(async () => {
    throw new TeamFunctionError('LEASE_MISMATCH');
  });
  await expect(createProductCatalog(deps, body(), ACTOR)).rejects.toMatchObject({
    code: 'LEASE_MISMATCH'
  });
  expect(drive.createConvertedFile).not.toHaveBeenCalled();
  expect(deps.startOperation).not.toHaveBeenCalled();
});

it('overlaps name discovery with resource planning and binding with sharing', async () => {
  const f = setup();
  let releaseName!: () => void;
  const nameGate = new Promise<void>(resolve => {
    releaseName = resolve;
  });
  const originalPlan = f.deps.planName;
  f.deps.planName = vi.fn(async input => {
    await nameGate;
    return originalPlan(input);
  });
  const originalDraw = f.deps.drawTexts;
  f.deps.drawTexts = vi.fn(async (...args) => {
    releaseName();
    return originalDraw(...args);
  });
  let releaseBind!: () => void;
  const bindGate = new Promise<void>(resolve => {
    releaseBind = resolve;
  });
  f.deps.bindIntent = vi.fn(async () => {
    await bindGate;
  });
  const originalPermissions = f.drive.listAnyonePermissions;
  f.drive.listAnyonePermissions = vi.fn(async id => {
    if (id !== 'drive-video') releaseBind();
    return originalPermissions(id);
  });
  await expect(createProductCatalog(f.deps, body(), ACTOR)).resolves.toMatchObject({
    outcome: 'created'
  });
  expect(f.deps.drawTexts).toHaveBeenCalledOnce();
  expect(f.deps.finalize).toHaveBeenCalledOnce();
});

it('drains an in-flight sharing failure before cleanup and preserves the binding failure', async () => {
  const f = setup();
  const failure = new TeamFunctionError('LEASE_MISMATCH');
  f.deps.bindIntent = vi.fn(async () => {
    throw failure;
  });
  let sharingSettled = false;
  const originalPermissions = f.drive.listAnyonePermissions;
  f.drive.listAnyonePermissions = vi.fn(async id => {
    if (id === 'drive-video') return originalPermissions(id);
    await Promise.resolve();
    sharingSettled = true;
    throw new TeamFunctionError('DRIVE_UNAVAILABLE');
  });
  f.drive.updateFileMetadata = vi.fn(async () => {
    expect(sharingSettled).toBe(true);
    return metadata();
  });
  await expect(createProductCatalog(f.deps, body(), ACTOR)).rejects.toBe(failure);
  expect(f.drive.updateFileMetadata).toHaveBeenCalledOnce();
  expect(f.deps.finalize).not.toHaveBeenCalled();
});

it('drains both resource draws before reporting the first failure', async () => {
  const f = setup();
  const failure = new TeamFunctionError('WRONG_STATE');
  let imagesSettled = false;
  f.deps.drawTexts = vi.fn(async () => {
    throw failure;
  });
  f.deps.drawImages = vi.fn(async () => {
    await Promise.resolve();
    await Promise.resolve();
    imagesSettled = true;
    return [];
  });
  await expect(createProductCatalog(f.deps, body(), ACTOR)).rejects.toBe(failure);
  expect(imagesSettled).toBe(true);
  expect(f.deps.startOperation).not.toHaveBeenCalled();
  expect(f.drive.createConvertedFile).not.toHaveBeenCalled();
});
