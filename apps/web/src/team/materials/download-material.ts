import { isMetadataBearingFileName, type TeamDownloadGrantResult } from '@video-compressor/shared';
import {
  browserTakesNext,
  fetchForDownload,
  saveBytesAsDownload,
  streamInBrowser
} from './browser-download';

/**
 * One door for "download this file" (073).
 *
 * A download is clean unless the person chose otherwise: no camera, phone, place, date, editor
 * or author in the file that lands on their disk. The browser cleans what it fetches itself
 * (every grant it gets is ≤ 32 MiB, so the bytes fit in memory); Soty cleans what goes through
 * the app. "Download with metadata", kept one level down in the same menu, is the original
 * byte-for-byte, the way the space holds it.
 *
 * The three places that used to repeat the browser-or-agent dance — the row and pane menu, the
 * explorer card and a task's attachment — now all come through here, so the rule cannot be
 * forgotten in one of them.
 */

export type DownloadMetadata = 'clean' | 'original';
export type DownloadDelivery = 'browser_handoff' | 'agent_saved';

export interface DownloadMaterialInput {
  teamId: string;
  materialId: string;
  fileName: string;
  metadata: DownloadMetadata;
  requestDownload(
    teamId: string,
    materialId: string,
    consumer: 'browser' | 'agent'
  ): Promise<TeamDownloadGrantResult>;
  downloadWithAgent(input: {
    transferUrl: string;
    transferGrant: Extract<TeamDownloadGrantResult, { kind: 'agent' }>['grant'];
    fileName: string;
    metadata: DownloadMetadata;
  }): Promise<unknown>;
  /**
   * A surface that already owns the local app's download (its dialogs and progress) takes the
   * agent path over itself instead of this module asking for an agent grant.
   */
  takeOverAgentPath?: () => Promise<void>;
  askAgentDestination?: boolean;
}

/** Raised when the browser cannot clean a file itself and Soty has to. */
const NEEDS_AGENT = 'AGENT_REQUIRED';

/**
 * 057 (R2 space, FR-039): the largest file the browser fetches into memory to clean it. Above it
 * a clean copy needs Soty; the original is still the browser's own download at any size.
 */
export const DIRECT_CLEAN_MAX_BYTES = 256 * 1024 * 1024;

/** The largest file the Drive relay hands a browser; the server refuses a larger one. */
export const DRIVE_BROWSER_MAX_BYTES = 32 * 1024 * 1024;

/** The containers `stripMediaMetadata` walks. Any other picture or video is cleaned by Soty. */
const BROWSER_CLEANABLE = new Set([
  'jpg',
  'jpeg',
  'jfif',
  'png',
  'apng',
  'webp',
  'gif',
  'heic',
  'heif',
  'avif',
  'mp4',
  'm4v',
  'mov',
  'qt',
  '3gp',
  '3g2'
]);

export type BrowserDownloadVerdict =
  | { ok: true }
  /** `size`: too large for the browser's path. `clean`: only Soty can make the clean copy. */
  | { ok: false; why: 'size' | 'clean' };

/**
 * Whether the browser alone can deliver this download — asked before the press (077).
 *
 * `downloadMaterial` below finds the same thing out by trying, which is right for running
 * it and wrong for offering it: without Soty, a download that would end in "open Soty" is
 * a locked one, and the menu has to know that while it is being drawn. The two must agree;
 * `tests/material-actions-agent.test.ts` holds them together.
 *
 * A size nobody knows is given the benefit of the doubt: the attempt is the check.
 */
export function browserDownloadVerdict(input: {
  backend: 'drive' | 'r2';
  sizeBytes: number | null | undefined;
  fileName: string;
  metadata: DownloadMetadata;
}): BrowserDownloadVerdict {
  const { backend, fileName, metadata } = input;
  const size = input.sizeBytes ?? null;
  const dot = fileName.lastIndexOf('.');
  const extension = dot >= 0 ? fileName.slice(dot + 1).toLowerCase() : '';
  const mustClean = metadata === 'clean' && isMetadataBearingFileName(fileName);
  if (backend === 'drive' && size !== null && size > DRIVE_BROWSER_MAX_BYTES)
    return { ok: false, why: 'size' };
  if (!mustClean) return { ok: true };
  if (!BROWSER_CLEANABLE.has(extension)) return { ok: false, why: 'clean' };
  if (backend === 'r2' && size !== null && size > DIRECT_CLEAN_MAX_BYTES)
    return { ok: false, why: 'clean' };
  return { ok: true };
}

function codeOf(error: unknown): string | null {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' ? code : error.message;
  }
  return null;
}

export async function downloadMaterial(input: DownloadMaterialInput): Promise<DownloadDelivery> {
  const viaAgent = async (): Promise<DownloadDelivery> => {
    if (input.takeOverAgentPath) {
      await input.takeOverAgentPath();
      return 'agent_saved';
    }
    const grant = await input.requestDownload(input.teamId, input.materialId, 'agent');
    if (grant.kind !== 'agent') throw new Error('INVALID_RESPONSE');
    await input.downloadWithAgent({
      transferUrl: grant.transferUrl,
      transferGrant: grant.grant,
      fileName: grant.fileName ?? input.fileName,
      metadata: input.metadata
    });
    return 'agent_saved';
  };
  if (input.askAgentDestination) return viaAgent();
  let grant: TeamDownloadGrantResult;
  try {
    grant = await input.requestDownload(input.teamId, input.materialId, 'browser');
  } catch (caught) {
    // A file only the local app may fetch (larger than the browser path takes).
    if (codeOf(caught) !== NEEDS_AGENT) throw caught;
    return viaAgent();
  }
  if (grant.kind === 'agent') {
    if (input.takeOverAgentPath) return viaAgent();
    await input.downloadWithAgent({
      transferUrl: grant.transferUrl,
      transferGrant: grant.grant,
      fileName: grant.fileName ?? input.fileName,
      metadata: input.metadata
    });
    return 'agent_saved';
  }
  const fileName = grant.fileName ?? input.fileName;
  if (grant.direct) {
    // An R2 file: the files host answers `attachment` and streams with Range, so the browser's
    // own download saves a large one — any size, resumable by the browser — unless it must be
    // cleaned. A small one comes through memory as from Drive: several in a row cannot collide.
    const inspect = !fileName.includes('.') || isMetadataBearingFileName(fileName);
    const size = grant.direct.sizeBytes;
    if (input.metadata === 'original' || !inspect) {
      if (size === null || size > DRIVE_BROWSER_MAX_BYTES) {
        await streamInBrowser(grant.rangeUrl, fileName);
        return 'browser_handoff';
      }
    } else if (size === null || size > DIRECT_CLEAN_MAX_BYTES) return viaAgent();
  }
  try {
    await saveInBrowser(grant.rangeUrl, fileName, input.metadata);
    return 'browser_handoff';
  } catch (caught) {
    // A container the browser does not walk (WebM, MKV, AVI…) is re-muxed by Soty.
    if (codeOf(caught) !== NEEDS_AGENT) throw caught;
    return viaAgent();
  }
}

/**
 * Fetches the file and hands it to the browser's own download as a same-origin blob — every
 * browser grant is ≤ 32 MiB, so it fits in memory. Clean unless the person asked for the original.
 *
 * Always through a blob, the original included: an `<a download>` pointing at another origin is
 * a suggestion Safari ignores, so a creative opened in a new tab and started playing instead of
 * saving (owner, 2026-11-25), and clicking through several in a row meant a tab each.
 */
async function saveInBrowser(
  url: string,
  fileName: string,
  metadata: DownloadMetadata
): Promise<void> {
  // A name without an extension is looked at by its bytes; a document is left as it came.
  const inspect = !fileName.includes('.') || isMetadataBearingFileName(fileName);
  // The cleaner comes with the file, not after it.
  const cleaner = metadata === 'clean' && inspect ? import('./clean-bytes') : null;
  cleaner?.catch(() => undefined);
  const fetched = await fetchForDownload(url);
  let bytes = fetched.bytes;
  if (cleaner) {
    const { stripMediaMetadata } = await cleaner;
    const result = stripMediaMetadata(bytes);
    // Not a picture or video at all (a name without an extension): saved as it came.
    const notMedia = result.format === 'unknown' && !isMetadataBearingFileName(fileName);
    if (!result.supported && !notMedia) throw new Error(NEEDS_AGENT);
    bytes = result.bytes;
  }
  await browserTakesNext();
  saveBytesAsDownload(bytes, fileName, fetched.type);
}
