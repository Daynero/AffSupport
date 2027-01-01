// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import {
  browserTakesNext,
  handoffBrowserDownload,
  saveBytesAsDownload,
  streamInBrowser
} from '../apps/web/src/team/materials/browser-download';
import { downloadMaterial } from '../apps/web/src/team/materials/download-material';

afterEach(() => vi.restoreAllMocks());

function clicks() {
  const clicked: HTMLAnchorElement[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement
  ) {
    clicked.push(this);
  });
  return clicked;
}

it('saves without a new tab, an opener or a workspace navigation, even for another origin', () => {
  // Safari ignores `download` on another origin and opens the file; a `_blank` there was a tab
  // per click that started playing the video (073, owner 2026-11-25).
  const clicked = clicks();
  handoffBrowserDownload('https://download.example/opaque-ticket', 'original.mp4');
  handoffBrowserDownload('https://download.example/other-ticket', 'other.mp4');
  expect(clicked).toHaveLength(2);
  for (const anchor of clicked) {
    expect(anchor.target).toBe('');
    expect(anchor.relList.contains('noopener')).toBe(true);
    expect(anchor.relList.contains('noreferrer')).toBe(true);
  }
  expect(clicked[0]!.download).toBe('original.mp4');
  expect(clicked[1]!.download).toBe('other.mp4');
  expect(document.querySelector('a')).toBeNull();
});

it('hands the bytes to the browser as a same-origin blob and lets it go afterwards', () => {
  vi.useFakeTimers();
  const clicked = clicks();
  const revoke = vi.fn();
  Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:local'), revokeObjectURL: revoke });
  saveBytesAsDownload(Uint8Array.from([1, 2, 3]), 'clip.mp4', 'video/mp4');
  expect(clicked[0]!.href).toBe('blob:local');
  expect(clicked[0]!.target).toBe('');
  expect(revoke).not.toHaveBeenCalled();
  vi.advanceTimersByTime(60_000);
  expect(revoke).toHaveBeenCalledWith('blob:local');
  vi.useRealTimers();
});

const MB = 1024 * 1024;
const take = (name: string, sizeBytes: number) =>
  downloadMaterial({
    teamId: 't',
    materialId: name,
    fileName: name,
    metadata: 'original',
    requestDownload: () =>
      Promise.resolve({
        kind: 'browser',
        rangeUrl: `https://files.test/${name}`,
        direct: { sizeBytes }
      } as never),
    downloadWithAgent: vi.fn()
  });

it('saves small files of a space from memory, so the next one cannot drop the last', async () => {
  const clicked = clicks();
  Object.assign(URL, { createObjectURL: () => 'blob:here', revokeObjectURL: vi.fn() });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('a;b'));
  await take('prices.csv', 3);
  await take('archive.zip', 32 * MB);
  expect(clicked.map(anchor => [anchor.href, anchor.download])).toEqual([
    ['blob:here', 'prices.csv'],
    ['blob:here', 'archive.zip']
  ]);
});

it('hands large files over one at a time, and nothing else is saved in between', async () => {
  vi.useFakeTimers();
  try {
    const clicked = clicks();
    const asked: Array<RequestInit | undefined> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      asked.push(init);
      return new Response(null);
    });
    const both = [take('one.zip', 33 * MB), take('two.zip', 33 * MB)];
    const free = vi.fn();
    await both[0];
    void browserTakesNext().then(free);
    await vi.advanceTimersByTimeAsync(1_400);
    expect(clicked.map(anchor => anchor.download)).toEqual(['one.zip']);
    await vi.advanceTimersByTimeAsync(200);
    await both[1];
    expect(clicked.map(anchor => anchor.download)).toEqual(['one.zip', 'two.zip']);
    expect(free).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_600);
    expect(free).toHaveBeenCalledOnce();
    // No preflight: the files host answers one with 405.
    expect(new Set(asked.map(init => init?.method))).toEqual(new Set(['HEAD']));
    expect(asked.some(init => init?.headers)).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

it('throws for a large file the host refuses, and does not hold the next one', async () => {
  const clicked = clicks();
  vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('{}', { status: 403 }));
  await expect(streamInBrowser('https://files.test/gone', 'gone.zip')).rejects.toThrow(
    'PERMISSION_DENIED'
  );
  await browserTakesNext();
  expect(clicked).toEqual([]);
});
