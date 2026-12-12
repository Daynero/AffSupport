import { nativeCatalogCellRows, type NativeCatalogSheet } from './catalog-native-sheet.ts';
import type { XlsxCell } from './xlsx.ts';
import { TeamFunctionError, redactForLog } from './errors.ts';
import { isRecord } from './validation.ts';
import { PRODUCT_CATALOG_ROWS_MAX } from './product-catalog.ts';

/**
 * The tallest grid of a catalog tab this client accepts. A tab's grid is what Google keeps, not
 * what the catalog fills: it is never shorter than the table, and a hand-grown one may be taller.
 * Never less than the 10 000 rows it accepted while a catalog held 400 products.
 */
const CATALOG_GRID_ROWS_MAX = Math.max(10_000, 2 * PRODUCT_CATALOG_ROWS_MAX);

export interface DriveCapabilities {
  canDownload: boolean;
  canListChildren: boolean;
  canAddChildren: boolean;
  canRename: boolean;
  canMoveItemWithinDrive: boolean;
  canMoveItemOutOfDrive: boolean;
  canModifyContent: boolean;
  canShare?: boolean;
  canTrash: boolean;
  canUntrash: boolean;
}

export interface DriveFileMetadata {
  id: string;
  name: string;
  mimeType: string;
  parents: string[];
  trashed: boolean;
  driveId: string | null;
  resourceKey: string | null;
  shortcutTargetId: string | null;
  shortcutTargetResourceKey: string | null;
  capabilities: DriveCapabilities;
  size: number | null;
  modifiedAt: string | null;
  version: string | null;
  checksum: string | null;
  ownedByMe?: boolean;
  webViewLink?: string | null;
  thumbnailLink?: string | null;
  /**
   * The marks this application put on the file, invisible to every other one.
   *
   * Drive shows these to nobody but the app that wrote them, which is what makes them the
   * right place to record that a folder is ours: a member may rename or move it, and the
   * mark survives both.
   */
  appProperties: Record<string, string>;
}

export interface DriveChange {
  fileId: string;
  removed: boolean;
  file: DriveFileMetadata | null;
}

export interface DriveListingPage {
  files: DriveFileMetadata[];
  nextPageToken: string | null;
  incompleteSearch: boolean;
  invalidEntries: number;
  /** This page finishes pagination without provider/parser coverage gaps. */
  complete: boolean;
}

function parseListing(payload: unknown): DriveListingPage {
  if (
    !isRecord(payload) ||
    !Array.isArray(payload.files) ||
    (payload.nextPageToken !== undefined &&
      (typeof payload.nextPageToken !== 'string' || payload.nextPageToken.length === 0)) ||
    (payload.incompleteSearch !== undefined && typeof payload.incompleteSearch !== 'boolean')
  ) {
    throw new TeamFunctionError('INVALID_RESPONSE');
  }
  const files = payload.files
    .map(parseMetadata)
    .filter((file): file is DriveFileMetadata => file !== null);
  const invalidEntries = payload.files.length - files.length;
  const incompleteSearch = payload.incompleteSearch === true;
  const nextPageToken = typeof payload.nextPageToken === 'string' ? payload.nextPageToken : null;
  return {
    files,
    nextPageToken,
    incompleteSearch,
    invalidEntries,
    complete: nextPageToken === null && !incompleteSearch && invalidEntries === 0
  };
}

const FILE_FIELDS = [
  'id',
  'name',
  'mimeType',
  'parents',
  'trashed',
  'driveId',
  'ownedByMe',
  'resourceKey',
  'shortcutDetails(targetId,targetMimeType,targetResourceKey)',
  'capabilities(canDownload,canListChildren,canAddChildren,canRename,canMoveItemWithinDrive,canMoveItemOutOfDrive,canModifyContent,canShare,canTrash,canUntrash)',
  'size',
  'modifiedTime',
  'version',
  'md5Checksum',
  'webViewLink',
  'thumbnailLink',
  'appProperties'
].join(',');

function parseAppProperties(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {};
  const marks: Record<string, string> = {};
  for (const [key, mark] of Object.entries(value)) {
    if (typeof mark === 'string') marks[key] = mark;
  }
  return marks;
}

function parseCapabilities(value: unknown): DriveCapabilities | null {
  if (!isRecord(value)) return null;
  const capability = (name: keyof DriveCapabilities) => value[name] === true;
  return {
    canDownload: capability('canDownload'),
    canListChildren: capability('canListChildren'),
    canAddChildren: capability('canAddChildren'),
    canRename: capability('canRename'),
    canMoveItemWithinDrive: capability('canMoveItemWithinDrive'),
    canMoveItemOutOfDrive: capability('canMoveItemOutOfDrive'),
    canModifyContent: capability('canModifyContent'),
    canShare: capability('canShare'),
    canTrash: capability('canTrash'),
    canUntrash: capability('canUntrash')
  };
}

function parseMetadata(value: unknown): DriveFileMetadata | null {
  if (
    !isRecord(value) ||
    typeof value.id !== 'string' ||
    value.id.length === 0 ||
    value.id.length > 1024 ||
    typeof value.name !== 'string' ||
    value.name.length === 0 ||
    value.name.length > 1024 ||
    typeof value.mimeType !== 'string' ||
    value.mimeType.length === 0 ||
    (value.parents !== undefined &&
      (!Array.isArray(value.parents) ||
        !value.parents.every(parent => typeof parent === 'string' && parent.length > 0))) ||
    typeof value.trashed !== 'boolean'
  ) {
    return null;
  }
  // Drive omits `parents` on a tree's top — My Drive's own root, a shared
  // drive's root, an item shared with the member but kept nowhere of theirs.
  // That is the end of an ancestry walk, not a malformed answer: read as a
  // file with no parents, the walk stops there and proves ROOT_ESCAPE.
  const parents: string[] = Array.isArray(value.parents) ? value.parents : [];
  const capabilities = parseCapabilities(value.capabilities);
  if (!capabilities) return null;
  const shortcut = isRecord(value.shortcutDetails) ? value.shortcutDetails : null;
  const parsedSize =
    typeof value.size === 'string' && /^\d+$/.test(value.size) ? Number(value.size) : null;
  return {
    id: value.id,
    name: value.name,
    mimeType: value.mimeType,
    parents,
    trashed: value.trashed,
    driveId: typeof value.driveId === 'string' ? value.driveId : null,
    resourceKey: typeof value.resourceKey === 'string' ? value.resourceKey : null,
    shortcutTargetId: shortcut && typeof shortcut.targetId === 'string' ? shortcut.targetId : null,
    shortcutTargetResourceKey:
      shortcut && typeof shortcut.targetResourceKey === 'string'
        ? shortcut.targetResourceKey
        : null,
    capabilities,
    size: parsedSize !== null && Number.isSafeInteger(parsedSize) ? parsedSize : null,
    modifiedAt: typeof value.modifiedTime === 'string' ? value.modifiedTime : null,
    version: typeof value.version === 'string' ? value.version : null,
    checksum: typeof value.md5Checksum === 'string' ? value.md5Checksum : null,
    webViewLink: typeof value.webViewLink === 'string' ? value.webViewLink : null,
    thumbnailLink: typeof value.thumbnailLink === 'string' ? value.thumbnailLink : null,
    ...(typeof value.ownedByMe === 'boolean' ? { ownedByMe: value.ownedByMe } : {}),
    appProperties: parseAppProperties(value.appProperties)
  };
}

/** The statuses Google routes a resumable PUT with. */
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * Where a redirect may send a chunk.
 *
 * Following a redirect is following an instruction from outside, so the target
 * is checked the same way the session URI itself is: https, a Google host, no
 * credentials in the URL. Google's upload routing lands on `*.googleapis.com`
 * or `*.googleusercontent.com`; anything else is refused rather than followed.
 */
function redirectTarget(location: string, from: URL): URL | null {
  let target: URL;
  try {
    target = new URL(location, from);
  } catch {
    return null;
  }
  const allowed =
    target.hostname === 'googleapis.com' ||
    target.hostname.endsWith('.googleapis.com') ||
    target.hostname.endsWith('.googleusercontent.com');
  if (target.protocol !== 'https:' || !allowed || target.username || target.password) return null;
  return target;
}

/** Drive's 403 reasons that mean throttling rather than a lost permission. */
/** Drive's «the owner's storage is full» (a 403 that no retry or permission can fix). */
const STORAGE_FULL_REASONS: ReadonlySet<string> = new Set([
  'storageQuotaExceeded',
  'teamDriveFileLimitExceeded'
]);
const RATE_LIMIT_REASONS: ReadonlySet<string> = new Set([
  'rateLimitExceeded',
  'userRateLimitExceeded',
  'dailyLimitExceeded',
  'sharingRateLimitExceeded'
]);

/**
 * The first `errors[]` entry of a Drive error body, or empty strings when the
 * body is not the JSON Drive documents. Never throws: the status decides.
 */
async function driveErrorReason(response: Response): Promise<{ reason: string; location: string }> {
  try {
    const body: unknown = await response.clone().json();
    const errors =
      typeof body === 'object' && body !== null && 'error' in body
        ? (body as { error?: { errors?: unknown } }).error?.errors
        : undefined;
    const first = Array.isArray(errors) ? errors[0] : undefined;
    if (typeof first !== 'object' || first === null) return { reason: '', location: '' };
    const { reason, location } = first as { reason?: unknown; location?: unknown };
    return {
      reason: typeof reason === 'string' ? reason : '',
      location: typeof location === 'string' ? location : ''
    };
  } catch {
    return { reason: '', location: '' };
  }
}

/** Same-response v2 evidence; never combine newer ETags with older ownership reads. */
export interface ProcessOutputRecoveryFile {
  id: string;
  name: string;
  mimeType: string;
  etag: string;
  parents: string[];
  trashed: boolean;
  size: number | null;
  checksum: string | null;
  ownedByMe: boolean;
  driveId: string | null;
  canTrash: boolean;
  appProperties: Record<string, string>;
}
export interface CatalogRenameFile {
  id: string;
  name: string;
  etag: string;
  parents: string[];
  trashed: boolean;
  canRename: boolean;
}

function isStrongDriveEtag(value: unknown): value is string {
  return typeof value === 'string' && /^"[\x21\x23-\x7e]{1,510}"$/u.test(value);
}

function parseProcessOutputRecoveryFile(value: unknown, fileId: string): ProcessOutputRecoveryFile {
  if (
    !isRecord(value) ||
    value.id !== fileId ||
    typeof value.title !== 'string' ||
    typeof value.mimeType !== 'string' ||
    !isStrongDriveEtag(value.etag) ||
    !Array.isArray(value.parents) ||
    !value.parents.every(p => isRecord(p) && typeof p.id === 'string') ||
    !isRecord(value.labels) ||
    typeof value.labels.trashed !== 'boolean' ||
    !isRecord(value.capabilities) ||
    typeof value.capabilities.canTrash !== 'boolean'
  ) {
    throw new TeamFunctionError('INVALID_RESPONSE');
  }
  const size =
    value.fileSize === undefined
      ? null
      : typeof value.fileSize === 'string' && /^\d+$/u.test(value.fileSize)
        ? Number(value.fileSize)
        : NaN;
  if (size !== null && (!Number.isSafeInteger(size) || size < 0))
    throw new TeamFunctionError('INVALID_RESPONSE');
  const checksum = value.md5Checksum === undefined ? null : value.md5Checksum;
  if (checksum !== null && (typeof checksum !== 'string' || !/^[a-f0-9]{32}$/u.test(checksum))) {
    throw new TeamFunctionError('INVALID_RESPONSE');
  }
  const appProperties: Record<string, string> = Object.create(null);
  if (value.properties !== undefined) {
    if (!Array.isArray(value.properties)) throw new TeamFunctionError('INVALID_RESPONSE');
    for (const property of value.properties) {
      if (
        !isRecord(property) ||
        typeof property.key !== 'string' ||
        typeof property.value !== 'string' ||
        !['PRIVATE', 'PUBLIC'].includes(String(property.visibility))
      )
        throw new TeamFunctionError('INVALID_RESPONSE');
      if (property.visibility !== 'PRIVATE') continue;
      if (Object.hasOwn(appProperties, property.key))
        throw new TeamFunctionError('INVALID_RESPONSE');
      appProperties[property.key] = property.value;
    }
  }
  return {
    id: fileId,
    name: value.title,
    mimeType: value.mimeType,
    etag: value.etag,
    parents: value.parents.map(p => (p as { id: string }).id),
    trashed: value.labels.trashed,
    size,
    checksum: checksum as string | null,
    ownedByMe: value.ownedByMe === true,
    driveId: typeof value.driveId === 'string' && value.driveId.length > 0 ? value.driveId : null,
    canTrash: value.capabilities.canTrash,
    appProperties
  };
}

/**
 * Pauses before a read is asked again after a transient Drive failure (production
 * 2026-11-12: one unanswered read during a launch's source check reached the person as
 * «Google Drive не відповідає», with nothing for them to do but press Retry).
 */
export const DRIVE_READ_RETRY_DELAYS_MS: readonly number[] = [400, 1_200];
const DRIVE_READ_MAX_INLINE_WAIT_MS = 1_200;
const TRANSIENT_DRIVE_STATUSES: ReadonlySet<number> = new Set([500, 502, 503, 504]);
function driveRetryAfter(response: Response): number {
  const raw = response.headers.get('retry-after');
  if (!raw) return 0;
  const value = /^\d+$/u.test(raw) ? Number(raw) * 1000 : Date.parse(raw) - Date.now();
  return Number.isFinite(value) ? Math.min(1_000_000_000, Math.max(0, Math.ceil(value))) : 0;
}

/** The tabs of a spreadsheet as Sheets describes them; anything else is not an answer. */
function nativeSheetsOf(data: unknown, fileId: string): NativeCatalogSheet[] {
  if (
    !isRecord(data) ||
    data.spreadsheetId !== fileId ||
    !Array.isArray(data.sheets) ||
    !data.sheets.length
  )
    throw new TeamFunctionError('INVALID_RESPONSE');
  return data.sheets.map(sheet => {
    const p = isRecord(sheet) && isRecord(sheet.properties) ? sheet.properties : null;
    const grid = p && isRecord(p.gridProperties) ? p.gridProperties : null;
    if (
      !p ||
      !grid ||
      p.sheetType !== 'GRID' ||
      typeof p.title !== 'string' ||
      typeof p.sheetId !== 'number' ||
      !Number.isSafeInteger(p.sheetId) ||
      p.sheetId < 0 ||
      typeof grid.rowCount !== 'number' ||
      !Number.isSafeInteger(grid.rowCount) ||
      grid.rowCount < 1 ||
      typeof grid.columnCount !== 'number' ||
      !Number.isSafeInteger(grid.columnCount) ||
      grid.columnCount < 1
    )
      throw new TeamFunctionError('INVALID_RESPONSE');
    return {
      sheetId: p.sheetId,
      title: p.title,
      rowCount: grid.rowCount,
      columnCount: grid.columnCount
    };
  });
}

export class GoogleDriveClient {
  readonly #accessToken: string;
  readonly #fetch: typeof fetch;
  readonly #sleep: (ms: number) => Promise<void>;

  constructor(
    accessToken: string,
    fetchImpl: typeof fetch = fetch,
    sleep: (ms: number) => Promise<void> = ms => new Promise(done => setTimeout(done, ms))
  ) {
    if (accessToken.length < 16) throw new TeamFunctionError('NEEDS_REAUTH');
    this.#accessToken = accessToken;
    this.#fetch = fetchImpl;
    this.#sleep = sleep;
  }

  /** A request-scoped transport budget; credentials remain private and the
   * original client is unchanged. Abort never proves a mutation did not apply. */
  withRequestDeadline(deadlineAt: number): GoogleDriveClient {
    if (!Number.isSafeInteger(deadlineAt)) throw new TeamFunctionError('INVALID_INPUT');
    const sleep = this.#sleep;
    return new GoogleDriveClient(
      this.#accessToken,
      async (input, init) => {
        const remaining = deadlineAt - Date.now();
        if (remaining <= 0) throw new TeamFunctionError('DRIVE_UNAVAILABLE');
        const timeout = AbortSignal.timeout(remaining);
        return this.#fetch(input, {
          ...init,
          signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout
        });
      },
      sleep
    );
  }

  async getFile(fileId: string, resourceKey?: string | null): Promise<DriveFileMetadata> {
    const url = new URL(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`);
    url.searchParams.set('fields', FILE_FIELDS);
    url.searchParams.set('supportsAllDrives', 'true');
    if (resourceKey) url.searchParams.set('resourceKey', resourceKey);
    const response = await this.#request(url);
    const parsed = parseMetadata(await response.json().catch(() => null));
    if (!parsed) throw new TeamFunctionError('INVALID_RESPONSE');
    return parsed;
  }

  /**
   * Whether a generated process-output id names a file. Drive answers 404 both
   * for an id never created and for a file the account cannot see, and
   * `#request` folds 404 into PERMISSION_DENIED; this asks the raw status. A
   * caller proves the account still sees the destination folder before it
   * takes 'absent' as proof that the upload never landed.
   */
  async probeProcessOutput(fileId: string, signal: AbortSignal): Promise<'present' | 'absent'> {
    signal.throwIfAborted();
    const url = new URL(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`);
    url.searchParams.set('fields', 'id');
    url.searchParams.set('supportsAllDrives', 'true');
    let response: Response;
    try {
      response = await this.#fetch(url, {
        headers: { authorization: `Bearer ${this.#accessToken}` },
        signal
      });
    } catch {
      throw new TeamFunctionError('DRIVE_UNAVAILABLE', { retryable: true });
    }
    if (response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return 'present';
    }
    if (response.status === 404) {
      const reason = await driveErrorReason(response);
      if (reason.reason === 'notFound') return 'absent';
      throw new TeamFunctionError('PERMISSION_DENIED');
    }
    if (response.status === 401) throw new TeamFunctionError('NEEDS_REAUTH');
    if (response.status === 429) throw new TeamFunctionError('RATE_LIMITED', { retryable: true });
    if (response.status === 403) {
      const reason = await driveErrorReason(response);
      if (RATE_LIMIT_REASONS.has(reason.reason))
        throw new TeamFunctionError('RATE_LIMITED', { retryable: true });
      throw new TeamFunctionError('PERMISSION_DENIED');
    }
    throw new TeamFunctionError('DRIVE_UNAVAILABLE', { retryable: response.status >= 500 });
  }

  /** v3 ignores If-Match; recovery deliberately uses the verified v2 contract. */
  async getProcessOutputRecoveryFile(
    fileId: string,
    signal: AbortSignal
  ): Promise<ProcessOutputRecoveryFile> {
    signal.throwIfAborted();
    const url = new URL(`https://www.googleapis.com/drive/v2/files/${encodeURIComponent(fileId)}`);
    url.searchParams.set('supportsAllDrives', 'true');
    url.searchParams.set(
      'fields',
      'id,title,mimeType,etag,parents(id),labels(trashed),fileSize,md5Checksum,ownedByMe,driveId,capabilities(canTrash),properties(key,value,visibility)'
    );
    const response = await this.#request(url, { signal });
    return parseProcessOutputRecoveryFile(await response.json().catch(() => null), fileId);
  }

  /** Request acknowledgement only. The caller must independently confirm trashed readback. */
  async trashProcessOutputConditionally(
    fileId: string,
    etag: string,
    signal: AbortSignal
  ): Promise<void> {
    if (!isStrongDriveEtag(etag)) throw new TeamFunctionError('INVALID_INPUT');
    signal.throwIfAborted();
    const url = new URL(`https://www.googleapis.com/drive/v2/files/${encodeURIComponent(fileId)}`);
    url.searchParams.set('supportsAllDrives', 'true');
    url.searchParams.set('fields', 'id,labels(trashed)');
    const response = await this.#request(url, {
      method: 'PATCH',
      signal,
      headers: { 'content-type': 'application/json; charset=utf-8', 'if-match': etag },
      body: JSON.stringify({ labels: { trashed: true } })
    });
    const payload: unknown = await response.json().catch(() => null);
    if (
      !isRecord(payload) ||
      payload.id !== fileId ||
      !isRecord(payload.labels) ||
      payload.labels.trashed !== true
    ) {
      throw new TeamFunctionError('INVALID_RESPONSE');
    }
  }

  /** Canonical rename uses the same verified v2 conditional-write contract. */
  async getCatalogRenameFile(fileId: string, signal: AbortSignal): Promise<CatalogRenameFile> {
    signal.throwIfAborted();
    const url = new URL(`https://www.googleapis.com/drive/v2/files/${encodeURIComponent(fileId)}`);
    url.searchParams.set('supportsAllDrives', 'true');
    url.searchParams.set(
      'fields',
      'id,title,etag,parents(id),labels(trashed),capabilities(canRename)'
    );
    const response = await this.#request(url, { signal });
    const value: unknown = await response.json().catch(() => null);
    if (
      !isRecord(value) ||
      value.id !== fileId ||
      typeof value.title !== 'string' ||
      !isStrongDriveEtag(value.etag) ||
      !Array.isArray(value.parents) ||
      !value.parents.every(parent => isRecord(parent) && typeof parent.id === 'string') ||
      !isRecord(value.labels) ||
      typeof value.labels.trashed !== 'boolean' ||
      !isRecord(value.capabilities) ||
      typeof value.capabilities.canRename !== 'boolean'
    )
      throw new TeamFunctionError('INVALID_RESPONSE');
    return {
      id: fileId,
      name: value.title,
      etag: value.etag,
      parents: value.parents.map(parent => (parent as { id: string }).id),
      trashed: value.labels.trashed,
      canRename: value.capabilities.canRename
    };
  }

  /** One attempt; the caller persists the exact ETag and reconciles every unknown reply. */
  async renameCatalogConditionally(
    fileId: string,
    etag: string,
    name: string,
    signal: AbortSignal
  ): Promise<void> {
    if (
      !isStrongDriveEtag(etag) ||
      !name.trim() ||
      name.length > 1024 ||
      /[\p{Cc}\p{Cs}]/u.test(name)
    )
      throw new TeamFunctionError('INVALID_INPUT');
    signal.throwIfAborted();
    const url = new URL(`https://www.googleapis.com/drive/v2/files/${encodeURIComponent(fileId)}`);
    url.searchParams.set('supportsAllDrives', 'true');
    url.searchParams.set('fields', 'id,title');
    const response = await this.#request(url, {
      method: 'PATCH',
      signal,
      headers: { 'content-type': 'application/json; charset=utf-8', 'if-match': etag },
      body: JSON.stringify({ title: name })
    });
    const value: unknown = await response.json().catch(() => null);
    if (!isRecord(value) || value.id !== fileId || value.title !== name)
      throw new TeamFunctionError('INVALID_RESPONSE');
  }

  /** Catalog-only parent change under the same strong-ETag authority as rename. */
  async moveCatalogConditionally(
    fileId: string,
    etag: string,
    oldParentId: string,
    newParentId: string,
    signal: AbortSignal
  ): Promise<void> {
    if (!isStrongDriveEtag(etag) || !oldParentId || !newParentId || oldParentId === newParentId)
      throw new TeamFunctionError('INVALID_INPUT');
    signal.throwIfAborted();
    const url = new URL(`https://www.googleapis.com/drive/v2/files/${encodeURIComponent(fileId)}`);
    url.searchParams.set('supportsAllDrives', 'true');
    url.searchParams.set('addParents', newParentId);
    url.searchParams.set('removeParents', oldParentId);
    url.searchParams.set('fields', 'id');
    const response = await this.#request(url, {
      method: 'PATCH',
      signal,
      headers: { 'content-type': 'application/json; charset=utf-8', 'if-match': etag },
      body: '{}'
    });
    const value: unknown = await response.json().catch(() => null);
    if (!isRecord(value) || value.id !== fileId) throw new TeamFunctionError('INVALID_RESPONSE');
  }

  async listFolders(input: {
    parentId: string;
    pageToken?: string | null;
    driveId?: string | null;
  }): Promise<DriveListingPage> {
    const url = new URL('https://www.googleapis.com/drive/v3/files');
    url.searchParams.set(
      'q',
      `'${input.parentId.replaceAll("'", "\\'")}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false`
    );
    url.searchParams.set('fields', `nextPageToken,incompleteSearch,files(${FILE_FIELDS})`);
    url.searchParams.set('pageSize', '100');
    url.searchParams.set('supportsAllDrives', 'true');
    url.searchParams.set('includeItemsFromAllDrives', 'true');
    if (input.pageToken) url.searchParams.set('pageToken', input.pageToken);
    if (input.driveId) {
      url.searchParams.set('corpora', 'drive');
      url.searchParams.set('driveId', input.driveId);
    }
    const response = await this.#request(url);
    const payload: unknown = await response.json().catch(() => null);
    return parseListing(payload);
  }

  async listChildren(input: {
    parentId: string;
    pageToken?: string | null;
    driveId?: string | null;
    /** Restrict conflict discovery without listing unrelated folder contents. */
    namePrefix?: string;
    /** Restrict app-owned cache discovery without listing unrelated files. */
    appProperty?: { key: string; value: string };
  }): Promise<DriveListingPage> {
    const url = new URL('https://www.googleapis.com/drive/v3/files');
    url.searchParams.set(
      'q',
      `'${input.parentId.replaceAll("'", "\\'")}' in parents and trashed = false`
    );
    if (input.namePrefix !== undefined) {
      const prefix = input.namePrefix.replaceAll('\\', '\\\\').replaceAll("'", "\\'");
      url.searchParams.set('q', `${url.searchParams.get('q')} and name contains '${prefix}'`);
    }
    if (input.appProperty) {
      const escape = (text: string) => text.replaceAll('\\', '\\\\').replaceAll("'", "\\'");
      url.searchParams.set(
        'q',
        `${url.searchParams.get('q')} and appProperties has { key='${escape(input.appProperty.key)}' and value='${escape(input.appProperty.value)}' }`
      );
    }
    url.searchParams.set('fields', `nextPageToken,incompleteSearch,files(${FILE_FIELDS})`);
    url.searchParams.set('pageSize', '100');
    url.searchParams.set('supportsAllDrives', 'true');
    url.searchParams.set('includeItemsFromAllDrives', 'true');
    if (input.pageToken) url.searchParams.set('pageToken', input.pageToken);
    if (input.driveId) {
      url.searchParams.set('corpora', 'drive');
      url.searchParams.set('driveId', input.driveId);
    }
    const response = await this.#request(url);
    const payload: unknown = await response.json().catch(() => null);
    return parseListing(payload);
  }

  /**
   * The names in a folder, for planning a free one. Only id and name are asked for: with the
   * full metadata Drive returns fewer than the page size asked (production 2026-12-04: a name
   * plan read 100 a page, ten pages, and a 1001-file «Restitched» folder stopped every restitch).
   */
  async listChildNames(input: {
    parentId: string;
    pageToken?: string | null;
    driveId?: string | null;
    namePrefix?: string;
  }): Promise<{
    files: Array<{ id: string; name: string }>;
    nextPageToken: string | null;
    incompleteSearch: boolean;
    invalidEntries: number;
  }> {
    const escape = (text: string) => text.replaceAll('\\', '\\\\').replaceAll("'", "\\'");
    let query = `'${escape(input.parentId)}' in parents and trashed = false`;
    if (input.namePrefix !== undefined) query += ` and name contains '${escape(input.namePrefix)}'`;
    const url = new URL('https://www.googleapis.com/drive/v3/files');
    url.searchParams.set('q', query);
    url.searchParams.set('fields', 'nextPageToken,incompleteSearch,files(id,name)');
    url.searchParams.set('pageSize', '1000');
    url.searchParams.set('supportsAllDrives', 'true');
    url.searchParams.set('includeItemsFromAllDrives', 'true');
    if (input.pageToken) url.searchParams.set('pageToken', input.pageToken);
    if (input.driveId) {
      url.searchParams.set('corpora', 'drive');
      url.searchParams.set('driveId', input.driveId);
    }
    const response = await this.#request(url);
    const payload: unknown = await response.json().catch(() => null);
    if (
      !isRecord(payload) ||
      !Array.isArray(payload.files) ||
      (payload.nextPageToken !== undefined &&
        (typeof payload.nextPageToken !== 'string' || payload.nextPageToken.length === 0)) ||
      (payload.incompleteSearch !== undefined && typeof payload.incompleteSearch !== 'boolean')
    )
      throw new TeamFunctionError('INVALID_RESPONSE');
    const files = payload.files.flatMap(file =>
      isRecord(file) &&
      typeof file.id === 'string' &&
      file.id.length > 0 &&
      typeof file.name === 'string'
        ? [{ id: file.id, name: file.name }]
        : []
    );
    return {
      files,
      nextPageToken: typeof payload.nextPageToken === 'string' ? payload.nextPageToken : null,
      incompleteSearch: payload.incompleteSearch === true,
      invalidEntries: payload.files.length - files.length
    };
  }

  async getStartPageToken(driveId: string | null): Promise<string> {
    const url = new URL('https://www.googleapis.com/drive/v3/changes/startPageToken');
    url.searchParams.set('supportsAllDrives', 'true');
    if (driveId) url.searchParams.set('driveId', driveId);
    const response = await this.#request(url);
    const payload: unknown = await response.json().catch(() => null);
    if (
      !isRecord(payload) ||
      typeof payload.startPageToken !== 'string' ||
      !payload.startPageToken
    ) {
      throw new TeamFunctionError('INVALID_RESPONSE', { retryable: true });
    }
    return payload.startPageToken;
  }

  async listChanges(input: { pageToken: string; driveId?: string | null }): Promise<{
    changes: DriveChange[];
    nextPageToken: string | null;
    newStartPageToken: string | null;
  }> {
    const url = new URL('https://www.googleapis.com/drive/v3/changes');
    url.searchParams.set('pageToken', input.pageToken);
    url.searchParams.set(
      'fields',
      `nextPageToken,newStartPageToken,changes(fileId,removed,file(${FILE_FIELDS}))`
    );
    url.searchParams.set('pageSize', '100');
    url.searchParams.set('supportsAllDrives', 'true');
    url.searchParams.set('includeItemsFromAllDrives', 'true');
    if (input.driveId) url.searchParams.set('driveId', input.driveId);
    const response = await this.#request(url);
    const payload: unknown = await response.json().catch(() => null);
    if (
      !isRecord(payload) ||
      !Array.isArray(payload.changes) ||
      (payload.nextPageToken !== undefined &&
        (typeof payload.nextPageToken !== 'string' || payload.nextPageToken.length === 0)) ||
      (payload.newStartPageToken !== undefined &&
        (typeof payload.newStartPageToken !== 'string' || payload.newStartPageToken.length === 0))
    ) {
      throw new TeamFunctionError('INVALID_RESPONSE');
    }
    const changes: DriveChange[] = [];
    for (const raw of payload.changes) {
      if (!isRecord(raw) || typeof raw.fileId !== 'string') {
        throw new TeamFunctionError('INVALID_RESPONSE');
      }
      // An omitted payload can legitimately indicate lost access. A present
      // but malformed or mismatched payload is not evidence of disappearance:
      // reject the page before the catalog can tombstone rows or advance its cursor.
      const file = raw.file === undefined || raw.file === null ? null : parseMetadata(raw.file);
      if (raw.file !== undefined && raw.file !== null && (!file || file.id !== raw.fileId)) {
        throw new TeamFunctionError('INVALID_RESPONSE', { retryable: true });
      }
      changes.push({ fileId: raw.fileId, removed: raw.removed === true, file });
    }
    return {
      changes,
      nextPageToken: typeof payload.nextPageToken === 'string' ? payload.nextPageToken : null,
      newStartPageToken:
        typeof payload.newStartPageToken === 'string' ? payload.newStartPageToken : null
    };
  }

  /**
   * Finds a folder this application marked, wherever the member has since put it.
   *
   * `appProperties` are private to the app that wrote them, so this cannot collide with
   * anybody else's marks, and it is searched across the whole drive on purpose: the answer
   * must survive the folder being dragged somewhere else.
   */
  async findFolderByAppProperty(input: {
    key: string;
    value: string;
    driveId?: string | null;
    parentId?: string;
  }): Promise<DriveFileMetadata | null> {
    const escape = (text: string) => text.replaceAll('\\', '\\\\').replaceAll("'", "\\'");
    const url = new URL('https://www.googleapis.com/drive/v3/files');
    url.searchParams.set(
      'q',
      `appProperties has { key='${escape(input.key)}' and value='${escape(input.value)}' } ` +
        `and mimeType = 'application/vnd.google-apps.folder' and trashed = false` +
        (input.parentId ? ` and '${escape(input.parentId)}' in parents` : '')
    );
    url.searchParams.set('fields', `files(${FILE_FIELDS})`);
    url.searchParams.set('pageSize', '10');
    url.searchParams.set('orderBy', 'createdTime');
    url.searchParams.set('supportsAllDrives', 'true');
    url.searchParams.set('includeItemsFromAllDrives', 'true');
    if (input.driveId) {
      url.searchParams.set('corpora', 'drive');
      url.searchParams.set('driveId', input.driveId);
    }
    const response = await this.#request(url);
    const payload: unknown = await response.json().catch(() => null);
    if (!isRecord(payload) || !Array.isArray(payload.files)) {
      throw new TeamFunctionError('INVALID_RESPONSE');
    }
    // More than one would mean somebody duplicated the folder; the oldest id wins simply by
    // being the one Drive lists first, and a second one is left alone rather than deleted.
    for (const file of payload.files) {
      const parsed = parseMetadata(file);
      if (parsed) return parsed;
    }
    return null;
  }

  async createFolder(input: {
    name: string;
    parentId: string;
    appProperties?: Record<string, string>;
  }): Promise<DriveFileMetadata> {
    if (
      input.name.length < 1 ||
      input.name.length > 1024 ||
      input.parentId.length < 1 ||
      input.name.includes('\0') ||
      /[\r\n]/u.test(input.name)
    ) {
      throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
    }
    const url = new URL('https://www.googleapis.com/drive/v3/files');
    url.searchParams.set('supportsAllDrives', 'true');
    url.searchParams.set('fields', FILE_FIELDS);
    const response = await this.#request(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({
        name: input.name,
        mimeType: 'application/vnd.google-apps.folder',
        parents: [input.parentId],
        ...(input.appProperties ? { appProperties: input.appProperties } : {})
      })
    });
    const metadata = parseMetadata(await response.json().catch(() => null));
    if (!metadata || metadata.mimeType !== 'application/vnd.google-apps.folder') {
      throw new TeamFunctionError('INVALID_RESPONSE', { retryable: false });
    }
    return metadata;
  }

  /** Drive-side duplicate of a file (folders cannot be copied by the API). */
  async copyFile(input: {
    fileId: string;
    name: string;
    parentId: string;
    resourceKey?: string | null;
  }): Promise<DriveFileMetadata> {
    if (
      input.name.length < 1 ||
      input.name.length > 1024 ||
      input.parentId.length < 1 ||
      input.name.includes('\0') ||
      /[\r\n]/u.test(input.name)
    ) {
      throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
    }
    const url = new URL(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(input.fileId)}/copy`
    );
    url.searchParams.set('supportsAllDrives', 'true');
    url.searchParams.set('fields', FILE_FIELDS);
    if (input.resourceKey) url.searchParams.set('resourceKey', input.resourceKey);
    const response = await this.#request(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ name: input.name, parents: [input.parentId] })
    });
    const metadata = parseMetadata(await response.json().catch(() => null));
    if (!metadata) throw new TeamFunctionError('INVALID_RESPONSE', { retryable: false });
    return metadata;
  }

  /**
   * Creates a file from bytes that Drive converts on the way in — an XLSX becoming a native
   * spreadsheet (022). One multipart request: the file never exists in its source format, so
   * there is no half-made original to clean up.
   */
  /** Search one catalog intent in its expected parent and credential scope. Never choose an arbitrary duplicate. */
  async findCatalogIntentFiles(input: {
    marker: string;
    parentId: string;
  }): Promise<DriveFileMetadata[]> {
    const escape = (value: string) => value.replaceAll('\\', '\\\\').replaceAll("'", "\\'");
    const url = new URL('https://www.googleapis.com/drive/v3/files');
    url.searchParams.set(
      'q',
      `(appProperties has { key='soty.catalog.intent' and value='${escape(input.marker)}' } or appProperties has { key='soty.catalog.nativeIntent' and value='${escape(input.marker)}' }) and '${escape(input.parentId)}' in parents and mimeType='application/vnd.google-apps.spreadsheet' and trashed=false`
    );
    url.searchParams.set('fields', `nextPageToken,incompleteSearch,files(${FILE_FIELDS})`);
    url.searchParams.set('pageSize', '10');
    url.searchParams.set('supportsAllDrives', 'true');
    url.searchParams.set('includeItemsFromAllDrives', 'true');
    const payload: unknown = await (await this.#request(url)).json();
    if (
      !isRecord(payload) ||
      !Array.isArray(payload.files) ||
      payload.files.length > 10 ||
      payload.nextPageToken !== undefined ||
      payload.incompleteSearch === true ||
      (payload.incompleteSearch !== undefined && typeof payload.incompleteSearch !== 'boolean')
    )
      throw new TeamFunctionError('LAUNCH_RESULT_UNCERTAIN');
    const files: DriveFileMetadata[] = [];
    for (const value of payload.files) {
      const file = parseMetadata(value);
      if (!file) throw new TeamFunctionError('INVALID_RESPONSE');
      files.push(file);
    }
    return files;
  }

  /** Bounded lookup for a Launch-created native video; duplicate or incomplete results stay uncertain. */
  async findLaunchRestitchFiles(input: {
    operationId: string;
    parentId: string;
  }): Promise<DriveFileMetadata[]> {
    const escape = (value: string) => value.replaceAll('\\', '\\\\').replaceAll("'", "\\'");
    const url = new URL('https://www.googleapis.com/drive/v3/files');
    url.searchParams.set(
      'q',
      `appProperties has { key='soty.launch.restitch.operation' and value='${escape(input.operationId)}' } and '${escape(input.parentId)}' in parents`
    );
    url.searchParams.set('fields', `nextPageToken,incompleteSearch,files(${FILE_FIELDS})`);
    url.searchParams.set('pageSize', '10');
    url.searchParams.set('supportsAllDrives', 'true');
    url.searchParams.set('includeItemsFromAllDrives', 'true');
    const payload: unknown = await (await this.#request(url)).json();
    if (
      !isRecord(payload) ||
      !Array.isArray(payload.files) ||
      payload.files.length > 1 ||
      payload.nextPageToken !== undefined ||
      payload.incompleteSearch === true ||
      (payload.incompleteSearch !== undefined && typeof payload.incompleteSearch !== 'boolean')
    )
      throw new TeamFunctionError('LAUNCH_RESULT_UNCERTAIN');
    return payload.files.map(value => {
      const file = parseMetadata(value);
      if (!file) throw new TeamFunctionError('INVALID_RESPONSE');
      return file;
    });
  }

  /** Atomic Drive marker and parent binding exist before the separate native cell write. */
  async createNativeSpreadsheet(input: {
    name: string;
    parentId: string;
    appProperties?: Record<string, string>;
  }): Promise<DriveFileMetadata> {
    if (
      !input.name ||
      input.name.length > 1024 ||
      !input.parentId ||
      input.name.includes(String.fromCharCode(0)) ||
      /[\r\n]/u.test(input.name)
    )
      throw new TeamFunctionError('INVALID_INPUT');
    const url = new URL('https://www.googleapis.com/drive/v3/files');
    url.searchParams.set('supportsAllDrives', 'true');
    url.searchParams.set('fields', FILE_FIELDS);
    const response = await this.#request(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({
        name: input.name,
        mimeType: 'application/vnd.google-apps.spreadsheet',
        parents: [input.parentId],
        appProperties: input.appProperties ?? {}
      })
    });
    const file = parseMetadata(await response.json().catch(() => null));
    if (!file || file.mimeType !== 'application/vnd.google-apps.spreadsheet')
      throw new TeamFunctionError('INVALID_RESPONSE');
    return file;
  }

  async getNativeSpreadsheetSheets(fileId: string): Promise<NativeCatalogSheet[]> {
    const url = new URL(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(fileId)}`
    );
    url.searchParams.set('fields', 'spreadsheetId,sheets.properties');
    const response = await this.#request(url);
    return nativeSheetsOf(await response.json().catch(() => null), fileId);
  }

  /**
   * The tabs and the spreadsheet's own markers under one key, in one read.
   *
   * 2026-11-25: a catalog update asked for the tabs and searched for its marker separately,
   * two of the five Sheets reads it spends — and Google allows a Drive owner sixty a minute.
   * Spreadsheet-level developer metadata comes with the spreadsheet itself; what is located
   * on a tab, a row or a column is not part of it and is not a marker of ours.
   */
  async getNativeSpreadsheetSheetsAndMarkers(
    fileId: string,
    key: string
  ): Promise<{ sheets: NativeCatalogSheet[]; markers: string[] }> {
    if (!fileId || !/^[a-zA-Z0-9_-]{1,128}$/u.test(key))
      throw new TeamFunctionError('INVALID_INPUT');
    const url = new URL(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(fileId)}`
    );
    url.searchParams.set(
      'fields',
      'spreadsheetId,sheets.properties,developerMetadata(metadataKey,metadataValue,visibility,location/locationType)'
    );
    const response = await this.#request(url);
    const data: unknown = await response.json().catch(() => null);
    const sheets = nativeSheetsOf(data, fileId);
    const metadata = isRecord(data) ? (data.developerMetadata ?? []) : null;
    if (!Array.isArray(metadata)) throw new TeamFunctionError('INVALID_RESPONSE');
    const markers = metadata.flatMap(entry => {
      if (!isRecord(entry)) throw new TeamFunctionError('INVALID_RESPONSE');
      const location = isRecord(entry.location) ? entry.location.locationType : 'SPREADSHEET';
      if (
        entry.metadataKey !== key ||
        entry.visibility !== 'DOCUMENT' ||
        location !== 'SPREADSHEET'
      )
        return [];
      if (typeof entry.metadataValue !== 'string' || entry.metadataValue.length > 1024)
        throw new TeamFunctionError('INVALID_RESPONSE');
      return [entry.metadataValue];
    });
    // The search this replaces refused more than two as well: a writer races or a sheet is copied.
    if (markers.length > 2) throw new TeamFunctionError('INVALID_RESPONSE');
    return { sheets, markers };
  }

  /** Read only two bounded catalog columns. Formula expressions remain literal,
   * so a computed/displayed URL cannot masquerade as a verified stored link.
   *
   * `tolerant` is for a reader that takes the product rows as they are and judges nothing
   * else: the sheet is Soty's output and people edit it. Only rows 1..expectedRows are asked
   * for, so whatever sits under the last product is never seen; a shorter grid reads as empty
   * cells, and a cell that is not text (a typed number) reads as its text. The strict form
   * stays for the one place that compares a sheet with what was written a moment ago. */
  async readNativeCatalogColumns(input: {
    fileId: string;
    sheetName: string;
    columns: readonly number[];
    rowCount: number;
    expectedRows: number;
    tolerant?: boolean;
  }): Promise<string[][]> {
    const tolerant = input.tolerant === true;
    if (
      !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/u.test(input.sheetName) ||
      !Number.isSafeInteger(input.rowCount) ||
      input.rowCount < (tolerant ? 1 : 3) ||
      (!tolerant && input.rowCount > CATALOG_GRID_ROWS_MAX) ||
      !Number.isSafeInteger(input.expectedRows) ||
      input.expectedRows < 3 ||
      input.expectedRows > PRODUCT_CATALOG_ROWS_MAX ||
      (!tolerant && input.expectedRows > input.rowCount) ||
      // 081: the tolerant reader may take up to eight columns in its one request (the editor).
      (tolerant
        ? input.columns.length < 2 || input.columns.length > 8
        : input.columns.length !== 2) ||
      new Set(input.columns).size !== input.columns.length ||
      input.columns.some(c => !Number.isSafeInteger(c) || c < 0 || c >= 64)
    )
      throw new TeamFunctionError('INVALID_INPUT');
    const column = (index: number) => {
      let value = index + 1,
        result = '';
      while (value) {
        value--;
        result = String.fromCharCode(65 + (value % 26)) + result;
        value = Math.floor(value / 26);
      }
      return result;
    };
    const lastRow = tolerant ? Math.min(input.rowCount, input.expectedRows) : input.rowCount;
    const ranges = input.columns.map(
      c => `${input.sheetName}!${column(c)}1:${column(c)}${lastRow}`
    );
    const url = new URL(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(input.fileId)}/values:batchGet`
    );
    ranges.forEach(range => url.searchParams.append('ranges', range));
    url.searchParams.set('majorDimension', 'COLUMNS');
    url.searchParams.set('valueRenderOption', 'FORMULA');
    const response = await this.#request(url),
      reader = response.body?.getReader();
    if (!reader) throw new TeamFunctionError('INVALID_RESPONSE');
    const max = 8 * 1024 * 1024,
      chunks: Uint8Array[] = [];
    let size = 0,
      eof = false;
    try {
      while (true) {
        const part = await reader.read();
        if (part.done) {
          eof = true;
          break;
        }
        size += part.value.byteLength;
        if (size > max) throw new TeamFunctionError('INVALID_RESPONSE');
        chunks.push(part.value);
      }
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      const data: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      if (
        !isRecord(data) ||
        data.spreadsheetId !== input.fileId ||
        !Array.isArray(data.valueRanges) ||
        data.valueRanges.length !== ranges.length
      )
        throw new TeamFunctionError('INVALID_RESPONSE');
      return data.valueRanges.map((range, index) => {
        if (
          !isRecord(range) ||
          typeof range.range !== 'string' ||
          range.range.replace(/'/gu, '') !== ranges[index] ||
          range.majorDimension !== 'COLUMNS'
        )
          throw new TeamFunctionError('INVALID_RESPONSE');
        if (tolerant) {
          // The Values API leaves `values` out altogether for a range with nothing in it.
          if (range.values === undefined)
            return Array.from({ length: input.expectedRows }, () => '');
          if (
            !Array.isArray(range.values) ||
            range.values.length !== 1 ||
            !Array.isArray(range.values[0])
          )
            throw new TeamFunctionError('INVALID_RESPONSE');
          const found = range.values[0] as unknown[];
          return Array.from({ length: input.expectedRows }, (_, i) => {
            const v = found[i];
            if (typeof v === 'string') return v.length > 8192 ? '' : v;
            return typeof v === 'number' || typeof v === 'boolean' ? String(v) : '';
          });
        }
        if (
          !Array.isArray(range.values) ||
          range.values.length !== 1 ||
          !Array.isArray(range.values[0])
        )
          throw new TeamFunctionError('INVALID_RESPONSE');
        // The envelope above is the provider's; what the cells hold is the sheet's. A value
        // under the last product row, a number, or a cell longer than anything Soty writes
        // was put there by hand, and no retry reads it differently. Production 2026-11-20
        // (DreamTeam, TR 84_v1): a 170-row video column pasted over a 108-product sheet
        // answered INVALID_RESPONSE, «спробуйте ще раз», every fifteen minutes for good.
        if (
          range.values[0].length > input.expectedRows ||
          range.values[0].some(v => typeof v !== 'string' || v.length > 8192)
        )
          throw new TeamFunctionError('SOURCE_CHANGED');
        // The provider explicitly returns this complete requested range. Trailing
        // empty cells are omitted by Values API; an absent range is rejected above.
        const cells = range.values[0] as string[];
        return Array.from({ length: input.expectedRows }, (_, i) => cells[i] ?? '');
      });
    } catch (error) {
      if (error instanceof TeamFunctionError) throw error;
      throw new TeamFunctionError('INVALID_RESPONSE');
    } finally {
      if (!eof) await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }

  /** Give the catalog tab its name back. A renamed tab is found by being the only one. */
  async renameNativeSpreadsheetSheet(input: {
    fileId: string;
    sheetId: number;
    title: string;
  }): Promise<void> {
    if (
      !input.fileId ||
      !Number.isSafeInteger(input.sheetId) ||
      input.sheetId < 0 ||
      !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/u.test(input.title)
    )
      throw new TeamFunctionError('INVALID_INPUT');
    const response = await this.#request(
      new URL(
        `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(input.fileId)}:batchUpdate`
      ),
      {
        method: 'POST',
        headers: { 'content-type': 'application/json; charset=utf-8' },
        body: JSON.stringify({
          requests: [
            {
              updateSheetProperties: {
                properties: { sheetId: input.sheetId, title: input.title },
                fields: 'title'
              }
            }
          ]
        }),
        signal: AbortSignal.timeout(30_000)
      }
    );
    const data: unknown = await response.json().catch(() => null);
    if (!isRecord(data) || data.spreadsheetId !== input.fileId)
      throw new TeamFunctionError('INVALID_RESPONSE');
  }

  /** Narrow Sheets mutation: literal cell values and one atomic receipt marker.
   * No formatting or identifiers are included. This is atomic batching, not a
   * compare-and-swap against collaborator edits.
   *
   * `frame` names the product area of the tab — the header rows and the products, the
   * template's columns. With it the same batch first makes the grid at least that large
   * (rows or columns someone deleted) and empties every row under it: a row under the last
   * product is a product of nobody's in the feed. A column someone added beside the template
   * is theirs and stays as it is. Values only; nothing is removed from the grid itself. */
  async writeNativeSpreadsheetCells(input: {
    fileId: string;
    updates: readonly {
      sheetId: number;
      rowIndex: number;
      columnIndex: number;
      values: readonly string[];
    }[];
    /** 081: absent for a writer that must leave the sheet's markers as they are (the editor). */
    marker?: { key: string; value: string; replacesValue?: string };
    frame?: {
      sheetId: number;
      rows: number;
      columns: number;
      /** The tab's grid as it was just read. */
      gridRows: number;
      gridColumns: number;
    };
  }): Promise<void> {
    const frame = input.frame;
    if (
      frame &&
      (!Number.isSafeInteger(frame.sheetId) ||
        frame.sheetId < 0 ||
        !Number.isSafeInteger(frame.rows) ||
        frame.rows < 3 ||
        frame.rows > PRODUCT_CATALOG_ROWS_MAX ||
        !Number.isSafeInteger(frame.columns) ||
        frame.columns < 1 ||
        frame.columns > 64 ||
        !Number.isSafeInteger(frame.gridRows) ||
        frame.gridRows < 1 ||
        !Number.isSafeInteger(frame.gridColumns) ||
        frame.gridColumns < 1 ||
        input.updates.some(
          u =>
            u.sheetId !== frame.sheetId ||
            u.rowIndex + u.values.length > frame.rows ||
            u.columnIndex >= frame.columns
        ))
    )
      throw new TeamFunctionError('INVALID_INPUT');
    if (
      !input.fileId ||
      input.updates.length < 1 ||
      input.updates.length > 64 ||
      (input.marker &&
        (!/^[a-zA-Z0-9_-]{1,128}$/u.test(input.marker.key) ||
          !/^[a-zA-Z0-9:_-]{1,1024}$/u.test(input.marker.value))) ||
      input.updates.some(
        u =>
          !Number.isSafeInteger(u.sheetId) ||
          u.sheetId < 0 ||
          !Number.isSafeInteger(u.rowIndex) ||
          u.rowIndex < 0 ||
          u.rowIndex > CATALOG_GRID_ROWS_MAX ||
          !Number.isSafeInteger(u.columnIndex) ||
          u.columnIndex < 0 ||
          u.columnIndex >= 64 ||
          u.values.length < 1 ||
          u.values.length > PRODUCT_CATALOG_ROWS_MAX ||
          u.rowIndex + u.values.length > CATALOG_GRID_ROWS_MAX ||
          u.values.some(v => typeof v !== 'string' || v.length > 8192)
      )
    )
      throw new TeamFunctionError('INVALID_INPUT');
    const requests: unknown[] = [];
    if (frame) {
      const { sheetId } = frame;
      // Grow first: a cell cannot be written outside the grid, and one request that fails
      // fails the whole batch.
      if (frame.gridRows < frame.rows)
        requests.push({
          appendDimension: { sheetId, dimension: 'ROWS', length: frame.rows - frame.gridRows }
        });
      if (frame.gridColumns < frame.columns)
        requests.push({
          appendDimension: {
            sheetId,
            dimension: 'COLUMNS',
            length: frame.columns - frame.gridColumns
          }
        });
      const gridRows = Math.max(frame.gridRows, frame.rows),
        gridColumns = Math.max(frame.gridColumns, frame.columns);
      // An updateCells with a range and no rows clears the named field over the range.
      if (gridRows > frame.rows)
        requests.push({
          updateCells: {
            range: {
              sheetId,
              startRowIndex: frame.rows,
              endRowIndex: gridRows,
              startColumnIndex: 0,
              endColumnIndex: gridColumns
            },
            fields: 'userEnteredValue'
          }
        });
    }
    for (const u of input.updates)
      requests.push({
        updateCells: {
          start: { sheetId: u.sheetId, rowIndex: u.rowIndex, columnIndex: u.columnIndex },
          rows: nativeCatalogCellRows(u.values.map(value => [{ t: 'string' as const, v: value }])),
          fields: 'userEnteredValue'
        }
      });
    if (input.marker && input.marker.replacesValue !== undefined) {
      if (!/^[a-zA-Z0-9:_-]{1,1024}$/u.test(input.marker.replacesValue))
        throw new TeamFunctionError('INVALID_INPUT');
      requests.push({
        deleteDeveloperMetadata: {
          dataFilter: {
            developerMetadataLookup: {
              metadataKey: input.marker.key,
              metadataValue: input.marker.replacesValue,
              visibility: 'DOCUMENT',
              locationType: 'SPREADSHEET'
            }
          }
        }
      });
    }
    if (input.marker)
      requests.push({
        createDeveloperMetadata: {
          developerMetadata: {
            metadataKey: input.marker.key,
            metadataValue: input.marker.value,
            visibility: 'DOCUMENT',
            location: { spreadsheet: true }
          }
        }
      });
    const body = JSON.stringify({ requests });
    if (new TextEncoder().encode(body).byteLength > 4 * 1024 * 1024)
      throw new TeamFunctionError('TOO_LARGE');
    const response = await this.#request(
      new URL(
        `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(input.fileId)}:batchUpdate`
      ),
      {
        method: 'POST',
        headers: { 'content-type': 'application/json; charset=utf-8' },
        body,
        signal: AbortSignal.timeout(60_000)
      }
    );
    const data: unknown = await response.json().catch(() => null);
    if (
      !isRecord(data) ||
      data.spreadsheetId !== input.fileId ||
      !Array.isArray(data.replies) ||
      data.replies.length !== requests.length
    )
      throw new TeamFunctionError('INVALID_RESPONSE');
  }

  /** Lookup only the original job receipt, never expose unrelated metadata. */
  async readNativeSpreadsheetMarkers(fileId: string, key: string): Promise<string[]> {
    if (!fileId || !/^[a-zA-Z0-9_-]{1,128}$/u.test(key))
      throw new TeamFunctionError('INVALID_INPUT');
    const response = await this.#request(
      new URL(
        `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(fileId)}/developerMetadata:search`
      ),
      {
        method: 'POST',
        headers: { 'content-type': 'application/json; charset=utf-8' },
        body: JSON.stringify({
          dataFilters: [
            {
              developerMetadataLookup: {
                metadataKey: key,
                visibility: 'DOCUMENT',
                locationType: 'SPREADSHEET'
              }
            }
          ]
        }),
        signal: AbortSignal.timeout(30_000)
      },
      // A search changes nothing: Google's «slow down» on it is waited out like any read's.
      { read: true }
    );
    const data: unknown = await response.json().catch(() => null);
    if (
      !isRecord(data) ||
      (data.matchedDeveloperMetadata !== undefined && !Array.isArray(data.matchedDeveloperMetadata))
    )
      throw new TeamFunctionError('INVALID_RESPONSE');
    const matches = (data.matchedDeveloperMetadata ?? []) as unknown[];
    if (matches.length > 2) throw new TeamFunctionError('INVALID_RESPONSE');
    return matches.map(match => {
      if (
        !isRecord(match) ||
        !isRecord(match.developerMetadata) ||
        match.developerMetadata.metadataKey !== key ||
        typeof match.developerMetadata.metadataValue !== 'string' ||
        match.developerMetadata.metadataValue.length > 1024
      )
        throw new TeamFunctionError('INVALID_RESPONSE');
      return match.developerMetadata.metadataValue;
    });
  }

  /** One atomic, idempotent overwrite of the frozen range; never append or shrink the grid. */
  async writeNativeSpreadsheetRows(input: {
    fileId: string;
    sheet: NativeCatalogSheet;
    sheetName: string;
    rows: XlsxCell[][];
  }): Promise<void> {
    const rows = nativeCatalogCellRows(input.rows);
    const width = Math.max(...input.rows.map(row => row.length));
    const payload = JSON.stringify({
      requests: [
        {
          updateSheetProperties: {
            properties: {
              sheetId: input.sheet.sheetId,
              title: input.sheetName,
              gridProperties: {
                rowCount: Math.max(input.sheet.rowCount, rows.length),
                columnCount: Math.max(input.sheet.columnCount, width)
              }
            },
            fields: 'title,gridProperties.rowCount,gridProperties.columnCount'
          }
        },
        {
          updateCells: {
            start: { sheetId: input.sheet.sheetId, rowIndex: 0, columnIndex: 0 },
            rows,
            fields: 'userEnteredValue,userEnteredFormat.numberFormat'
          }
        }
      ]
    });
    if (new TextEncoder().encode(payload).byteLength > 10 * 1024 * 1024)
      throw new TeamFunctionError('TOO_LARGE');
    const url = new URL(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(input.fileId)}:batchUpdate`
    );
    const response = await this.#request(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: payload,
      signal: AbortSignal.timeout(60_000)
    });
    const data: unknown = await response.json().catch(() => null);
    if (
      !isRecord(data) ||
      data.spreadsheetId !== input.fileId ||
      !Array.isArray(data.replies) ||
      data.replies.length !== 2
    )
      throw new TeamFunctionError('INVALID_RESPONSE');
  }

  async createConvertedFile(input: {
    name: string;
    parentId: string;
    sourceMimeType: string;
    targetMimeType: string;
    bytes: Uint8Array<ArrayBuffer>;
    appProperties?: Record<string, string>;
  }): Promise<DriveFileMetadata> {
    if (
      input.name.length < 1 ||
      input.name.length > 1024 ||
      input.parentId.length < 1 ||
      input.name.includes(String.fromCharCode(0)) ||
      /[\r\n]/u.test(input.name)
    ) {
      throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
    }
    if (input.bytes.byteLength > 10 * 1024 * 1024) {
      throw new TeamFunctionError('TOO_LARGE', { retryable: false });
    }
    const boundary = `soty-${crypto.randomUUID()}`;
    const encoder = new TextEncoder();
    const head = encoder.encode(
      `--${boundary}\r\ncontent-type: application/json; charset=utf-8\r\n\r\n` +
        JSON.stringify({
          name: input.name,
          mimeType: input.targetMimeType,
          parents: [input.parentId],
          ...(input.appProperties ? { appProperties: input.appProperties } : {})
        }) +
        `\r\n--${boundary}\r\ncontent-type: ${input.sourceMimeType}\r\n\r\n`
    );
    const tail = encoder.encode(`\r\n--${boundary}--\r\n`);
    const body = new Uint8Array(new ArrayBuffer(head.length + input.bytes.length + tail.length));
    body.set(head, 0);
    body.set(input.bytes, head.length);
    body.set(tail, head.length + input.bytes.length);

    const url = new URL('https://www.googleapis.com/upload/drive/v3/files');
    url.searchParams.set('uploadType', 'multipart');
    url.searchParams.set('supportsAllDrives', 'true');
    url.searchParams.set('fields', FILE_FIELDS);
    const response = await this.#request(url, {
      method: 'POST',
      headers: { 'content-type': `multipart/related; boundary=${boundary}` },
      body,
      // A conversion is slower than a metadata call; still bounded.
      signal: AbortSignal.timeout(60_000)
    });
    const metadata = parseMetadata(await response.json().catch(() => null));
    if (!metadata || metadata.mimeType !== input.targetMimeType) {
      throw new TeamFunctionError('INVALID_RESPONSE', { retryable: false });
    }
    return metadata;
  }

  /**
   * Rewrites an existing converted file in place (023): the same file id, so the same link, with
   * new contents converted on the way in — a catalog sheet whose product IDs moved on. The
   * returned id and type are checked, because a sheet that silently became another file would
   * leave the ad platforms reading a link that no longer changes.
   */
  async updateConvertedFile(input: {
    fileId: string;
    resourceKey?: string | null;
    sourceMimeType: string;
    targetMimeType: string;
    bytes: Uint8Array<ArrayBuffer>;
    appProperties?: Record<string, string>;
  }): Promise<DriveFileMetadata> {
    if (input.fileId.length < 1) {
      throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
    }
    if (input.bytes.byteLength > 10 * 1024 * 1024) {
      throw new TeamFunctionError('TOO_LARGE', { retryable: false });
    }
    const boundary = `soty-${crypto.randomUUID()}`;
    const encoder = new TextEncoder();
    const head = encoder.encode(
      `--${boundary}\r\ncontent-type: application/json; charset=utf-8\r\n\r\n` +
        JSON.stringify({
          mimeType: input.targetMimeType,
          ...(input.appProperties ? { appProperties: input.appProperties } : {})
        }) +
        `\r\n--${boundary}\r\ncontent-type: ${input.sourceMimeType}\r\n\r\n`
    );
    const tail = encoder.encode(`\r\n--${boundary}--\r\n`);
    const body = new Uint8Array(new ArrayBuffer(head.length + input.bytes.length + tail.length));
    body.set(head, 0);
    body.set(input.bytes, head.length);
    body.set(tail, head.length + input.bytes.length);

    const url = new URL(
      `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(input.fileId)}`
    );
    url.searchParams.set('uploadType', 'multipart');
    url.searchParams.set('supportsAllDrives', 'true');
    url.searchParams.set('fields', FILE_FIELDS);
    if (input.resourceKey) url.searchParams.set('resourceKey', input.resourceKey);
    const response = await this.#request(url, {
      method: 'PATCH',
      headers: { 'content-type': `multipart/related; boundary=${boundary}` },
      body,
      signal: AbortSignal.timeout(60_000)
    });
    const metadata = parseMetadata(await response.json().catch(() => null));
    if (!metadata || metadata.id !== input.fileId || metadata.mimeType !== input.targetMimeType) {
      throw new TeamFunctionError('INVALID_RESPONSE', { retryable: false });
    }
    return metadata;
  }

  /**
   * Deletes a file for good — not a trash (023, re-stitched copies the updater has used).
   *
   * The only permanent delete in the product. Its one caller passes ids the database recorded as
   * the updater's own retired copies, never a material id from a request. A file already gone
   * counts as deleted.
   */
  async deleteFile(fileId: string): Promise<{ deleted: boolean }> {
    if (fileId.length < 1) throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
    const url = new URL(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`);
    url.searchParams.set('supportsAllDrives', 'true');
    let response: Response;
    try {
      response = await this.#fetch(url, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${this.#accessToken}` },
        signal: AbortSignal.timeout(15_000)
      });
    } catch {
      throw new TeamFunctionError('DRIVE_UNAVAILABLE', { retryable: true });
    }
    if (response.status === 404) return { deleted: false };
    if (response.ok) return { deleted: true };
    if (response.status === 401) throw new TeamFunctionError('NEEDS_REAUTH');
    if (response.status === 412)
      throw new TeamFunctionError('SOURCE_CHANGED', { retryable: false });
    if (response.status === 403) throw new TeamFunctionError('PERMISSION_DENIED');
    if (response.status === 429) throw new TeamFunctionError('RATE_LIMITED', { retryable: true });
    if (response.status === 400 && url.searchParams.has('pageToken')) {
      throw new TeamFunctionError('INVALID_INPUT', {
        retryable: true,
        details: { reason: 'PAGE_TOKEN_REJECTED' }
      });
    }
    throw new TeamFunctionError('DRIVE_UNAVAILABLE', { retryable: response.status >= 500 });
  }

  async listAnyonePermissions(fileId: string): Promise<Array<{ id: string; role: string }>> {
    const permissions: Array<{ id: string; role: string }> = [];
    const seenTokens = new Set<string>();
    let pageToken: string | null = null;
    // Shared drives can paginate permissions. A partial list must never prove
    // that an exact Launch-owned grant disappeared after a lost DELETE reply.
    for (let page = 0; page < 50; page++) {
      const url = new URL(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/permissions`
      );
      url.searchParams.set('supportsAllDrives', 'true');
      url.searchParams.set('pageSize', '100');
      url.searchParams.set('fields', 'nextPageToken,permissions(id,type,role)');
      if (pageToken !== null) url.searchParams.set('pageToken', pageToken);
      const response = await this.#request(url);
      const payload: unknown = await response.json().catch(() => null);
      if (
        !isRecord(payload) ||
        !Array.isArray(payload.permissions) ||
        (payload.nextPageToken !== undefined &&
          (typeof payload.nextPageToken !== 'string' ||
            !payload.nextPageToken ||
            payload.nextPageToken.length > 2048 ||
            /\p{Cc}/u.test(payload.nextPageToken)))
      )
        throw new TeamFunctionError('INVALID_RESPONSE');
      for (const raw of payload.permissions) {
        if (
          !isRecord(raw) ||
          typeof raw.id !== 'string' ||
          !raw.id ||
          typeof raw.type !== 'string' ||
          typeof raw.role !== 'string'
        )
          throw new TeamFunctionError('INVALID_RESPONSE');
        if (raw.type === 'anyone') permissions.push({ id: raw.id, role: raw.role });
      }
      const next = payload.nextPageToken;
      if (next === undefined) return permissions;
      if (typeof next !== 'string' || seenTokens.has(next))
        throw new TeamFunctionError('INVALID_RESPONSE');
      seenTokens.add(next);
      pageToken = next;
    }
    throw new TeamFunctionError('INVALID_RESPONSE');
  }

  async createAnyoneReaderPermission(fileId: string): Promise<{ id: string; role: 'reader' }> {
    const url = new URL(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/permissions`
    );
    url.searchParams.set('supportsAllDrives', 'true');
    // Notification flags apply only to user/group permissions, never anyone.
    // https://developers.google.com/workspace/drive/api/reference/rest/v3/permissions/create
    url.searchParams.set('fields', 'id,type,role');
    const response = await this.#request(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ type: 'anyone', role: 'reader', allowFileDiscovery: false })
    });
    const payload: unknown = await response.json().catch(() => null);
    if (
      !isRecord(payload) ||
      typeof payload.id !== 'string' ||
      payload.id.length < 1 ||
      payload.id.length > 200 ||
      /\p{Cc}/u.test(payload.id) ||
      payload.type !== 'anyone' ||
      payload.role !== 'reader'
    ) {
      throw new TeamFunctionError('INVALID_RESPONSE');
    }
    return { id: payload.id, role: 'reader' };
  }

  /** Deletes only the permission ID supplied by a fenced cleanup plan. */
  async deletePermission(fileId: string, permissionId: string): Promise<void> {
    if (
      !fileId ||
      !permissionId ||
      fileId.length > 200 ||
      permissionId.length > 200 ||
      /\p{Cc}/u.test(fileId) ||
      /\p{Cc}/u.test(permissionId)
    )
      throw new TeamFunctionError('INVALID_INPUT');
    const url = new URL(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/permissions/${encodeURIComponent(permissionId)}`
    );
    url.searchParams.set('supportsAllDrives', 'true');
    await this.#request(url, { method: 'DELETE' });
  }

  async downloadFileRange(input: {
    fileId: string;
    resourceKey?: string | null;
    maximumBytes: number;
  }): Promise<{ bytes: Uint8Array<ArrayBuffer>; totalBytes: number | null }> {
    const maximumBytes = Math.min(Math.max(Math.trunc(input.maximumBytes), 1), 32 * 1024 * 1024);
    const url = new URL(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(input.fileId)}`
    );
    url.searchParams.set('alt', 'media');
    url.searchParams.set('supportsAllDrives', 'true');
    if (input.resourceKey) url.searchParams.set('resourceKey', input.resourceKey);
    const response = await this.#request(url, {
      headers: { range: `bytes=0-${maximumBytes - 1}` }
    });
    const reader = response.body?.getReader();
    if (!reader) throw new TeamFunctionError('DRIVE_UNAVAILABLE', { retryable: true });
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.byteLength > maximumBytes) {
        await reader.cancel();
        throw new TeamFunctionError('INVALID_RESPONSE', { retryable: false });
      }
      chunks.push(value);
      size += value.byteLength;
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const contentRange = response.headers.get('content-range');
    const totalMatch = contentRange?.match(/\/(\d+)$/);
    const contentLength = Number(response.headers.get('content-length'));
    const totalBytes = totalMatch
      ? Number(totalMatch[1])
      : Number.isSafeInteger(contentLength) && contentLength >= 0
        ? contentLength
        : null;
    return { bytes, totalBytes: Number.isSafeInteger(totalBytes) ? totalBytes : null };
  }

  /**
   * Opens one provider byte range without buffering it. The caller owns the
   * response body and must forward or cancel it. This is intentionally the
   * only streaming primitive exposed by the credential-bearing Drive client.
   */
  /** Native catalogs have no blob bytes: request a bounded XLSX export instead. */
  async exportCatalogSpreadsheet(input: {
    fileId: string;
    resourceKey?: string | null;
    signal?: AbortSignal;
  }): Promise<Response> {
    const url = new URL(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(input.fileId)}/export`
    );
    url.searchParams.set(
      'mimeType',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    return this.#request(url, {
      signal: input.signal
        ? AbortSignal.any([input.signal, AbortSignal.timeout(60_000)])
        : AbortSignal.timeout(60_000),
      ...(input.resourceKey
        ? { headers: { 'x-goog-drive-resource-keys': `${input.fileId}/${input.resourceKey}` } }
        : {})
    });
  }

  async fetchFileRange(input: {
    fileId: string;
    resourceKey?: string | null;
    start: number;
    end: number;
    signal?: AbortSignal;
    /**
     * Read a file Drive has flagged as malware or spam — the owner can, with a
     * click-through, in Drive itself. Only for reads that never run the bytes:
     * the archive inspection looks at a ZIP's entry list (011, findings J3).
     */
    acknowledgeAbuse?: boolean;
  }): Promise<Response> {
    if (
      !Number.isSafeInteger(input.start) ||
      !Number.isSafeInteger(input.end) ||
      input.start < 0 ||
      input.end < input.start ||
      input.end - input.start + 1 > 32 * 1024 * 1024
    ) {
      throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
    }
    const url = new URL(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(input.fileId)}`
    );
    url.searchParams.set('alt', 'media');
    url.searchParams.set('supportsAllDrives', 'true');
    if (input.resourceKey) url.searchParams.set('resourceKey', input.resourceKey);
    if (input.acknowledgeAbuse) url.searchParams.set('acknowledgeAbuse', 'true');
    return this.#request(url, {
      headers: { range: `bytes=${input.start}-${input.end}` },
      signal: input.signal
        ? AbortSignal.any([input.signal, AbortSignal.timeout(15_000)])
        : undefined
    });
  }

  /**
   * Reads the provider-generated visual thumbnail without exposing the provider
   * URL or the shared Drive credential to the browser.  Drive owns this URL;
   * we still restrict it to Google's image hosts before requesting it.
   */
  async fetchThumbnail(input: { thumbnailLink: string; signal?: AbortSignal }): Promise<Response> {
    let url: URL;
    try {
      url = new URL(input.thumbnailLink);
    } catch {
      throw new TeamFunctionError('INVALID_RESPONSE', { retryable: false });
    }
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.hash ||
      !isGoogleThumbnailHost(url.hostname)
    ) {
      throw new TeamFunctionError('INVALID_RESPONSE', { retryable: false });
    }
    return this.#request(url, {
      headers: { accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8' },
      signal: input.signal
        ? AbortSignal.any([input.signal, AbortSignal.timeout(15_000)])
        : undefined
    });
  }

  /** The caller must durably bind this unused ID before attempting creation. */
  async generateFileId(): Promise<string> {
    const url = new URL('https://www.googleapis.com/drive/v3/files/generateIds');
    url.searchParams.set('count', '1');
    url.searchParams.set('space', 'drive');
    url.searchParams.set('type', 'files');
    url.searchParams.set('fields', 'ids');
    const response = await this.#request(url);
    const payload: unknown = await response.json().catch(() => null);
    if (
      !isRecord(payload) ||
      !Array.isArray(payload.ids) ||
      payload.ids.length !== 1 ||
      typeof payload.ids[0] !== 'string' ||
      !/^[A-Za-z0-9_-]{1,200}$/u.test(payload.ids[0])
    ) {
      throw new TeamFunctionError('INVALID_RESPONSE', { retryable: false });
    }
    return payload.ids[0];
  }

  async startResumableUpload(input: {
    name: string;
    mimeType: string;
    sizeBytes: number;
    parentId: string;
    existingFileId?: string | null;
    /** A provider-generated ID for a new file; never an overwrite target. */
    newFileId?: string;
    appProperties?: Record<string, string>;
  }): Promise<{ sessionUri: string; expiresAt: string }> {
    if (
      input.name.length < 1 ||
      input.name.length > 1024 ||
      input.mimeType.length < 1 ||
      !Number.isSafeInteger(input.sizeBytes) ||
      input.sizeBytes < 0 ||
      input.parentId.length < 1 ||
      (input.existingFileId && (input.appProperties || input.newFileId !== undefined)) ||
      (input.newFileId !== undefined &&
        (typeof input.newFileId !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/u.test(input.newFileId)))
    ) {
      throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
    }
    const path = input.existingFileId
      ? `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(input.existingFileId)}`
      : 'https://www.googleapis.com/upload/drive/v3/files';
    const url = new URL(path);
    url.searchParams.set('uploadType', 'resumable');
    url.searchParams.set('supportsAllDrives', 'true');
    const metadata = input.existingFileId
      ? { name: input.name }
      : {
          ...(input.newFileId ? { id: input.newFileId } : {}),
          name: input.name,
          mimeType: input.mimeType,
          parents: [input.parentId],
          ...(input.appProperties ? { appProperties: input.appProperties } : {})
        };
    const response = await this.#request(url, {
      method: input.existingFileId ? 'PATCH' : 'POST',
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'x-upload-content-length': String(input.sizeBytes),
        'x-upload-content-type': input.mimeType
      },
      body: JSON.stringify(metadata)
    });
    const location = response.headers.get('location');
    if (!location) throw new TeamFunctionError('INVALID_RESPONSE', { retryable: false });
    let session: URL;
    try {
      session = new URL(location);
    } catch {
      throw new TeamFunctionError('INVALID_RESPONSE', { retryable: false });
    }
    if (
      session.protocol !== 'https:' ||
      !['www.googleapis.com', 'content.googleapis.com'].includes(session.hostname) ||
      session.username ||
      session.password ||
      session.hash
    ) {
      throw new TeamFunctionError('INVALID_RESPONSE', { retryable: false });
    }
    return {
      sessionUri: session.toString(),
      expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString()
    };
  }

  async relayResumableChunk(input: {
    sessionUri: string;
    contentRange: string;
    contentLength: number;
    body: ReadableStream<Uint8Array> | null;
    signal?: AbortSignal;
  }): Promise<Response> {
    let url: URL;
    try {
      url = new URL(input.sessionUri);
    } catch {
      throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
    }
    if (
      url.protocol !== 'https:' ||
      !['www.googleapis.com', 'content.googleapis.com'].includes(url.hostname) ||
      url.username ||
      url.password ||
      url.hash ||
      !Number.isSafeInteger(input.contentLength) ||
      input.contentLength < 0
    ) {
      throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
    }
    /*
     * The chunk is read into memory before it is sent.
     *
     * Google answers a resumable PUT with a redirect to the host that will
     * actually take the bytes, and a redirect cannot be followed with a stream
     * for a body — a stream is read once and there is nothing left to send the
     * second time. Chunks are two megabytes (see `resumableUpload`), and the
     * length is already bounded by the caller, so holding one is cheap.
     */
    const payload = input.body
      ? new Uint8Array(await new Response(input.body).arrayBuffer())
      : null;
    if (!payload || payload.byteLength !== input.contentLength) {
      throw new TeamFunctionError('INVALID_INPUT', { retryable: false });
    }
    const send = (target: URL) =>
      this.#fetch(target, {
        method: 'PUT',
        headers: {
          authorization: `Bearer ${this.#accessToken}`,
          'content-length': String(input.contentLength),
          'content-range': input.contentRange
        },
        body: payload,
        signal: input.signal ?? AbortSignal.timeout(30_000),
        /*
         * `manual`, not `error`. Every upload of more than one chunk died here:
         * Google redirects the PUT to a regional upload host, and refusing the
         * redirect turned Google's ordinary routing into "Drive is not
         * responding" — after the person had already waited out the transfer.
         * Not `follow` either: a redirect is followed once, by hand, and only
         * to a host on the list below.
         */
        redirect: 'manual'
      });
    let response: Response;
    try {
      response = await send(url);
      const location = response.headers.get('location');
      if (REDIRECT_STATUSES.has(response.status) && location) {
        const next = redirectTarget(location, url);
        if (!next) throw new TeamFunctionError('INVALID_RESPONSE', { retryable: false });
        response = await send(next);
        // One hop only: a second redirect is a loop, not a route.
        if (REDIRECT_STATUSES.has(response.status) && response.headers.get('location')) {
          throw new TeamFunctionError('INVALID_RESPONSE', { retryable: false });
        }
      }
    } catch (failure) {
      if (failure instanceof TeamFunctionError) throw failure;
      /*
       * The chunk never got an answer: the connection died, or the thirty
       * second timeout above fired. Both reach the person as "Drive is not
       * responding", and reached us as nothing at all — which is why an upload
       * that failed every time looked exactly like Drive being busy.
       */
      console.error(
        'relay-chunk-unreachable',
        JSON.stringify(
          redactForLog({
            contentRange: input.contentRange,
            contentLength: input.contentLength,
            error:
              failure instanceof Error ? { name: failure.name, message: failure.message } : failure
          })
        )
      );
      throw new TeamFunctionError('DRIVE_UNAVAILABLE', { retryable: true });
    }
    if ([200, 201, 308].includes(response.status)) return response;
    if (response.status === 401) throw new TeamFunctionError('NEEDS_REAUTH');
    if (response.status === 412)
      throw new TeamFunctionError('SOURCE_CHANGED', { retryable: false });
    if (response.status === 403 || response.status === 404) {
      throw new TeamFunctionError('PERMISSION_DENIED');
    }
    if (response.status === 429) {
      throw new TeamFunctionError('RATE_LIMITED', { retryable: true });
    }
    // Whatever Google said, said once in the log: the caller only ever learns
    // "unavailable", and without this nobody can tell a quota from an outage.
    console.error(
      'relay-chunk-refused',
      JSON.stringify(
        redactForLog({
          status: response.status,
          contentRange: input.contentRange,
          body: await response.text().catch(() => null)
        })
      )
    );
    throw new TeamFunctionError('DRIVE_UNAVAILABLE', { retryable: response.status >= 500 });
  }

  async updateFileMetadata(input: {
    fileId: string;
    resourceKey?: string | null;
    name?: string;
    trashed?: boolean;
    addParentId?: string;
    removeParentIds?: string[];
  }): Promise<DriveFileMetadata> {
    const url = new URL(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(input.fileId)}`
    );
    url.searchParams.set('supportsAllDrives', 'true');
    url.searchParams.set('fields', FILE_FIELDS);
    if (input.resourceKey) url.searchParams.set('resourceKey', input.resourceKey);
    if (input.addParentId) url.searchParams.set('addParents', input.addParentId);
    if (input.removeParentIds?.length) {
      url.searchParams.set('removeParents', input.removeParentIds.join(','));
    }
    const body: Record<string, unknown> = {};
    if (input.name !== undefined) body.name = input.name;
    if (input.trashed !== undefined) body.trashed = input.trashed;
    const response = await this.#request(url, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify(body)
    });
    const metadata = parseMetadata(await response.json().catch(() => null));
    if (!metadata) throw new TeamFunctionError('INVALID_RESPONSE', { retryable: false });
    return metadata;
  }

  async updateSmallFileContent(input: {
    fileId: string;
    resourceKey?: string | null;
    mimeType: string;
    // Explicitly backed by an ArrayBuffer, not the default ArrayBufferLike. A plain
    // `Uint8Array` also admits a SharedArrayBuffer backing, which is not a valid request
    // body — so the upload below would not type-check, and the imprecision hid that.
    bytes: Uint8Array<ArrayBuffer>;
  }): Promise<DriveFileMetadata> {
    if (input.bytes.byteLength > 1024 * 1024) {
      throw new TeamFunctionError('TOO_LARGE', { retryable: false });
    }
    const url = new URL(
      `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(input.fileId)}`
    );
    url.searchParams.set('uploadType', 'media');
    url.searchParams.set('supportsAllDrives', 'true');
    url.searchParams.set('fields', FILE_FIELDS);
    if (input.resourceKey) url.searchParams.set('resourceKey', input.resourceKey);
    const response = await this.#request(url, {
      method: 'PATCH',
      headers: { 'content-type': input.mimeType },
      body: input.bytes
    });
    const metadata = parseMetadata(await response.json().catch(() => null));
    if (!metadata) throw new TeamFunctionError('INVALID_RESPONSE', { retryable: false });
    return metadata;
  }

  async #request(
    url: URL,
    init: RequestInit = {},
    /** A POST that only looks (a metadata search) is a read too; its body is a string. */
    options: { read?: boolean } = {}
  ): Promise<Response> {
    // Only a read is asked again: it changes nothing, so a second answer is the same
    // answer. A write keeps one attempt — a lost reply never proves it did not apply.
    const read = options.read === true || (init.method ?? 'GET').toUpperCase() === 'GET';
    for (let attempt = 0; ; attempt++) {
      const retry = read && attempt < DRIVE_READ_RETRY_DELAYS_MS.length;
      let response: Response;
      try {
        response = await this.#fetch(url, {
          ...init,
          headers: { authorization: `Bearer ${this.#accessToken}`, ...init.headers },
          signal: init.signal ?? AbortSignal.timeout(15_000)
        });
      } catch (error) {
        // A connection that failed is asked again; a request that used its whole
        // timeout, a caller's cancellation and a spent deadline are not.
        if (
          retry &&
          !(error instanceof TeamFunctionError) &&
          !(error instanceof Error && error.name === 'TimeoutError') &&
          !init.signal?.aborted
        ) {
          await this.#sleep(DRIVE_READ_RETRY_DELAYS_MS[attempt]!);
          continue;
        }
        throw new TeamFunctionError('DRIVE_UNAVAILABLE', { retryable: true });
      }
      // 5xx, and Drive's «slow down» (429, or 403 with a rate-limit reason), are asked
      // again after a pause; a 403 that means «you may not» is answered at once.
      const slowDown =
        response.status === 429 ||
        (response.status === 403 &&
          RATE_LIMIT_REASONS.has((await driveErrorReason(response.clone())).reason));
      const retryAfterMs = driveRetryAfter(response);
      if (
        retry &&
        retryAfterMs <= DRIVE_READ_MAX_INLINE_WAIT_MS &&
        (TRANSIENT_DRIVE_STATUSES.has(response.status) || slowDown)
      ) {
        // Honor short provider pauses here; hand longer waits to durable scheduling
        // with their floor intact instead of keeping an Edge request asleep.
        await response.body?.cancel().catch(() => undefined);
        await this.#sleep(Math.max(DRIVE_READ_RETRY_DELAYS_MS[attempt]!, retryAfterMs));
        continue;
      }
      return this.#classify(response);
    }
  }

  async #classify(response: Response): Promise<Response> {
    if (response.ok) return response;
    const retryAfterMs = driveRetryAfter(response);
    const details = retryAfterMs ? { retryAfterMs } : undefined;
    if (response.status === 401) throw new TeamFunctionError('NEEDS_REAUTH');
    if (response.status === 412)
      throw new TeamFunctionError('SOURCE_CHANGED', { retryable: false });
    const reason = await driveErrorReason(response);
    if (reason.reason === 'exportSizeLimitExceeded')
      throw new TeamFunctionError('CATALOG_EXPORT_TOO_LARGE', { retryable: false });
    // Production 2026-11-24: the owner's Google storage filled up mid-round, every upload was
    // answered 403 storageQuotaExceeded, and the person read «У вас немає дозволу» — and the
    // computer parked its background work as revoked. A full storage is its own answer.
    if (response.status === 403 && STORAGE_FULL_REASONS.has(reason.reason))
      throw new TeamFunctionError('DRIVE_STORAGE_FULL', { retryable: false });
    if (response.status === 403 || response.status === 404) {
      // Drive spells "slow down" with the same status as "you may not": only
      // the reason tells them apart, and the first must never retire a job.
      if (RATE_LIMIT_REASONS.has(reason.reason)) {
        throw new TeamFunctionError('RATE_LIMITED', { retryable: true, details });
      }
      // Still «you may not» for every caller; a caller that knows what it read may tell a file
      // that is gone (404) from one it is refused (2026-11-24: a deleted catalog video).
      throw new TeamFunctionError(
        'PERMISSION_DENIED',
        response.status === 404 ? { details: { notFound: true } } : {}
      );
    }
    if (response.status === 429)
      throw new TeamFunctionError('RATE_LIMITED', { retryable: true, details });
    if (response.status === 400 && reason.location === 'pageToken') {
      // An expired listing or changes page token restarts that page with a
      // fresh generation (028); it says nothing about the connection.
      throw new TeamFunctionError('INVALID_INPUT', {
        retryable: true,
        details: { reason: 'PAGE_TOKEN_REJECTED' }
      });
    }
    throw new TeamFunctionError('DRIVE_UNAVAILABLE', {
      retryable: response.status >= 500,
      details
    });
  }
}

function isGoogleThumbnailHost(hostname: string): boolean {
  const host = hostname.toLocaleLowerCase('en-US');
  return (
    host === 'drive.google.com' ||
    host === 'docs.google.com' ||
    host === 'googleusercontent.com' ||
    host.endsWith('.googleusercontent.com')
  );
}

export async function proveLiveAncestry(input: {
  /** Only reads: a caller that proves many files in one run may hand in a memoizing reader. */
  client: Pick<GoogleDriveClient, 'getFile'>;
  fileId: string;
  rootFolderId: string;
  resourceKey?: string | null;
  maximumDepth?: number;
  /** Cache only ancestors for one authorized request; the selected target stays fresh. */
  readAncestor?: (id: string) => Promise<DriveFileMetadata>;
  allowTrashedTarget?: boolean;
  /**
   * The catalog places a shortcut by its own parents, like any other listed
   * item. An authorization proof keeps refusing it: a shortcut must never
   * grant what its target would not.
   */
  allowShortcutTarget?: boolean;
}): Promise<DriveFileMetadata> {
  const maximumDepth = Math.min(Math.max(input.maximumDepth ?? 100, 1), 100);
  const target = await input.client.getFile(input.fileId, input.resourceKey);
  if (target.trashed && !input.allowTrashedTarget) throw new TeamFunctionError('NOT_FOUND');
  if (target.id === input.rootFolderId) return target;
  if (target.shortcutTargetId && !input.allowShortcutTarget) {
    throw new TeamFunctionError('UNSUPPORTED_MEDIA');
  }

  let frontier = [...target.parents];
  const visited = new Set<string>();
  for (let depth = 0; depth < maximumDepth && frontier.length > 0; depth += 1) {
    const next: string[] = [];
    for (const parentId of frontier) {
      if (parentId === input.rootFolderId) return target;
      if (visited.has(parentId)) continue;
      visited.add(parentId);
      const parent = await (input.readAncestor ?? input.client.getFile.bind(input.client))(
        parentId
      );
      if (parent.trashed) continue;
      next.push(...parent.parents);
    }
    frontier = next;
  }
  throw new TeamFunctionError('ROOT_ESCAPE');
}

export function requireDriveCapability(
  metadata: DriveFileMetadata,
  capability: keyof DriveCapabilities
): void {
  if (!metadata.capabilities[capability]) throw new TeamFunctionError('PERMISSION_DENIED');
}
