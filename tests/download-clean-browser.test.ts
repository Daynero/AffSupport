import { afterEach, expect, it, vi } from 'vitest';
import { downloadMaterial } from '../apps/web/src/team/materials/download-material';

/** The browser's own clean download (073): its cleaner is a chunk that comes with the press. */
const { saved } = vi.hoisted(() => ({ saved: [] as string[] }));
const PHONE = 'iPhone 15 Pro';
const segment = (marker: number, payload: Buffer) => {
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([head, payload]);
};
const picture = Buffer.concat([
  Buffer.from([0xff, 0xd8]),
  segment(0xe1, Buffer.from(`Exif\0\0MM\0*\0\0\0\u0008\0\0\0\0\0\0${PHONE}`, 'latin1')),
  segment(0xdb, Buffer.alloc(65)),
  segment(0xc0, Buffer.from([8, 0, 1, 0, 1, 1, 1, 0x11, 0])),
  Buffer.from([0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0, 0x12, 0x34, 0xff, 0xd9])
]);

vi.mock('../apps/web/src/team/materials/browser-download', () => ({
  fetchForDownload: () => Promise.resolve({ bytes: new Uint8Array(picture), type: 'image/jpeg' }),
  browserTakesNext: () => Promise.resolve(),
  streamInBrowser: vi.fn(),
  saveBytesAsDownload: (bytes: Uint8Array) => saved.push(Buffer.from(bytes).toString('latin1'))
}));

const press = (metadata: 'clean' | 'original') =>
  downloadMaterial({
    teamId: 't',
    materialId: 'm',
    fileName: 'photo.jpg',
    metadata,
    requestDownload: () =>
      Promise.resolve({ kind: 'browser', rangeUrl: 'https://files.test/x' } as never),
    downloadWithAgent: vi.fn()
  });

afterEach(() => {
  saved.length = 0;
  vi.doUnmock('../apps/web/src/team/materials/clean-bytes');
});

it('saves the picture without the phone, and the original when asked for it', async () => {
  await press('clean');
  await press('original');
  expect(saved.map(bytes => bytes.includes(PHONE))).toEqual([false, true]);
});

it('saves nothing when the cleaner did not load', async () => {
  vi.doMock('../apps/web/src/team/materials/clean-bytes', () => {
    throw new Error('Failed to fetch dynamically imported module');
  });
  vi.resetModules();
  await expect(press('clean')).rejects.toThrow();
  expect(saved).toEqual([]);
});
