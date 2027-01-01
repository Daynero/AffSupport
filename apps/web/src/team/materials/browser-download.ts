/**
 * The browser's half of a download (073).
 *
 * The bytes are fetched and saved from a same-origin blob. An anchor with `download` that points
 * at another origin is only a hint: Safari ignores it and opens the file — a video in a new tab
 * that starts playing — so a creative saved that way was a tab per click (owner, 2026-11-25).
 */

async function askForFile(url: string, headers?: Record<string, string>): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(url, { credentials: 'omit', cache: 'no-store', headers });
  } catch (cause) {
    throw new Error('DRIVE_UNAVAILABLE', { cause });
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(
      response.status === 401 || response.status === 403 ? 'PERMISSION_DENIED' : 'DRIVE_UNAVAILABLE'
    );
  }
  return response;
}

export async function fetchForDownload(url: string): Promise<{ bytes: Uint8Array; type: string }> {
  const response = await askForFile(url);
  return {
    bytes: new Uint8Array(await response.arrayBuffer()),
    type: response.headers.get('content-type') ?? 'application/octet-stream'
  };
}

/** Saves bytes under a name; same-origin, no new tab, nothing left in the document. */
export function saveBytesAsDownload(bytes: Uint8Array, fileName: string, type: string): void {
  const blobUrl = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type }));
  try {
    handoffBrowserDownload(blobUrl, fileName);
  } finally {
    // The click starts the save synchronously; a minute is generous for the browser to read it.
    window.setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
  }
}

/**
 * Clicks a detached anchor that saves `url` under `fileName`. Never `target="_blank"`: for a blob
 * it is pointless, and for a response that says `attachment` there is no navigation to keep the
 * workspace from — while a browser that does navigate (Safari, another origin) would open a tab.
 */
export function handoffBrowserDownload(url: string, fileName: string): void {
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.rel = 'noopener noreferrer';
  anchor.click();
}

/** What the browser gets past the host's answer to turn the click into a download. */
const HANDOFF_SETTLE_MS = 1_500;

let handingOver: Promise<void> = Promise.resolve();

/** Answers once the last streamed download is surely the browser's: nothing is saved before. */
export const browserTakesNext = (): Promise<void> => handingOver;

/** One byte of the file: whether the host gives it, and that it has answered by now. */
async function probe(url: string): Promise<void> {
  const response = await askForFile(url, { range: 'bytes=0-0' });
  await response.body?.cancel().catch(() => undefined);
}

/**
 * A file the browser streams to the disk itself, one at a time. Until the host answers, the click
 * is a navigation, and the page's next one drops it without a word: of five archives taken in a
 * row the last one came. The page is never told when it became a download, so the next waits for
 * the host to answer once more. A file the host refuses is thrown, not lost.
 */
export function streamInBrowser(url: string, fileName: string): Promise<void> {
  const handed = handingOver.then(async () => {
    await probe(url);
    handoffBrowserDownload(url, fileName);
  });
  handingOver = handed.then(
    async () => {
      await probe(url).catch(() => undefined);
      await new Promise(resolve => window.setTimeout(resolve, HANDOFF_SETTLE_MS));
    },
    () => undefined
  );
  return handed;
}
