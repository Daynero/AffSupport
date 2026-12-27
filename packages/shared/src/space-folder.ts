/**
 * «Відкрити як папку»: a space of Soty as a folder on this computer. What a page may ask of the
 * program here, and what the program says back.
 *
 * Three take part. The page has the session of the person and asks the server for the pass; the
 * agent carries messages; the native host owns the folder, its secret and its files. The state comes
 * on the agent's event stream (`SPACE_FOLDER_CHANNEL`), whole each time, so nobody polls.
 *
 * Turning on: `prepare` → the server's `/mount`, asked by the page → `connect`. The secret of the
 * pass is made by the host and never leaves it: a page sees the hash, and no answer, error or
 * journal has the secret, the hash or the path of a file.
 *
 * Both sides parse what they get: the page and the program are updated apart.
 */

export const SPACE_FOLDER_CHANNEL = 'space-folder';
export const SPACE_FOLDER_ROUTES = {
  prepare: '/api/space-folder/prepare',
  connect: '/api/space-folder/connect',
  command: '/api/space-folder/command'
} as const;

/** `{error}` of the three routes. */
export const SPACE_FOLDER_ERRORS = [
  /** 400: the request is not one of these. */
  'SPACE_FOLDER_INVALID',
  /** 404: this person has no such folder, file, question or notice here. */
  'SPACE_FOLDER_NOT_FOUND',
  /** 409: the folder is there and has a pass that works; there is nothing to prepare. */
  'SPACE_FOLDER_CONNECTED',
  /** 501: no native host here serves folders. */
  'SPACE_FOLDER_UNSUPPORTED',
  /** 503: the host did not confirm within 6 s. The same request may be sent again. */
  'SPACE_FOLDER_NO_ANSWER',
  /** 500 */
  'SPACE_FOLDER_FAILED'
] as const;
export type SpaceFolderError = (typeof SPACE_FOLDER_ERRORS)[number];

/**
 * Every code a page may write into its diagnostics about the folder; any other goes as `UNKNOWN`. The
 * refusals of the server, the ways an answer is lost, and what a file did not go up for.
 */
export const SPACE_FOLDER_DIAGNOSTIC_CODES = [
  ...SPACE_FOLDER_ERRORS,
  // `/mount`
  'UNAUTHORIZED',
  'RIGHT_LOST',
  'FOLDER_OFF',
  'SPACE_BLOCKED',
  'TOKEN_USED',
  'BUSY',
  'BAD_FIELD',
  // The way there, and an answer that is not one.
  'NO_ANSWER',
  'CONNECTION_FAILED',
  'TIMEOUT',
  'INVALID_RESPONSE',
  'PERSON_CHANGED',
  // `failed.why` of the program, and no word from it at all.
  'ADD_SYSTEM',
  'ADD_SERVER',
  'ADD_NO_ROOM',
  'ADD_UNKNOWN',
  'ADD_SILENT',
  // Of a file.
  'QUOTA',
  'TOO_LARGE',
  'BAD_NAME',
  'TOO_DEEP',
  'PROGRAM',
  'GONE',
  'STILL_OPEN',
  'CHECKSUM',
  'STORAGE_UNAVAILABLE',
  'PARENT_GONE',
  'CYCLE',
  'REFUSED',
  'INTERNAL',
  'UNKNOWN'
] as const;
export type SpaceFolderDiagnosticCode = (typeof SPACE_FOLDER_DIAGNOSTIC_CODES)[number];

/* ── Turning on ─────────────────────────────────────────────────────────── */

export interface SpaceFolderPrepare {
  team: string;
  person: string;
  /** The server has refused the hash as used (`TOKEN_USED`): make another secret. */
  fresh?: boolean;
}

/**
 * Goes to `/mount` as it is. The new secret lies beside the pass that works and touches nothing. The
 * same answer until the folder is connected; without `connect` the secret is erased after an hour.
 */
export interface SpaceFolderPass {
  installation: string;
  hostHash: string;
  tokenHash: string;
}

/**
 * The server has said yes. Also after `sign-in`: the folder and its queue stay as they are. When
 * somebody else has this space as a folder here, theirs is taken away now, and not at `prepare`: the
 * server could still have refused.
 */
export interface SpaceFolderConnect {
  team: string;
  person: string;
  /** The name of the space; the host makes the name of the folder of it. */
  space: string;
  /** `expiresAt` of `/mount`. */
  expiresAt: string;
}

/* ── State ──────────────────────────────────────────────────────────────── */

/**
 * - `connecting` — the host takes the list and adds the folder to the system.
 * - `enable` — macOS waits for its own «Увімкнути» in the Finder.
 * - `listing` — the files are being read, `listed` of `total`; also when the space starts a new history.
 * - `on` — it works.
 * - `waiting` — it is switched off as soon as everything is sent; `stay` calls that off.
 * - `leaving` — it is being taken away. After that the folder is not in the list.
 */
export const SPACE_FOLDER_PHASES = [
  'connecting',
  'enable',
  'listing',
  'on',
  'waiting',
  'leaving'
] as const;
export type SpaceFolderPhase = (typeof SPACE_FOLDER_PHASES)[number];

/**
 * - `offline` — the server cannot be reached.
 * - `sign-in` — the pass is over; the page turns on again with `prepare`, without a question.
 * - `hold` — the plan of the space has run out: the folder stays, nothing is sent.
 * - `update` — the server wants a newer Soty.
 */
export const SPACE_FOLDER_CONNECTIONS = ['good', 'offline', 'sign-in', 'hold', 'update'] as const;
export type SpaceFolderConnection = (typeof SPACE_FOLDER_CONNECTIONS)[number];

/** Gigabytes as the Finder counts them, and every size a page shows beside a limit is in the same. */
export const SPACE_FOLDER_GIGABYTE = 1_000_000_000;
/** Gigabytes; `auto` leaves it to the system. */
export const SPACE_FOLDER_LIMITS = ['auto', '10', '50', '100', '200'] as const;
export type SpaceFolderLimit = (typeof SPACE_FOLDER_LIMITS)[number];

/** Why the folder could not be added; the folder is then not on this computer. */
export const SPACE_FOLDER_FAILURES = ['system', 'server', 'no-room', 'unknown'] as const;
export type SpaceFolderFailure = (typeof SPACE_FOLDER_FAILURES)[number];

/** A file that is not in the space yet. */
export interface SpaceFolderFile {
  /** Of the file on this computer: a file that was never sent has no id in the space. */
  id: string;
  name: string;
  /** 0–1 on its way up; null while it waits. */
  fraction: number | null;
  /** The refusal of the server as it calls it (`QUOTA`, `TOO_LARGE`, `BAD_NAME`…); null without one. */
  problem: string | null;
}

export interface SpaceFolderStorage {
  /** Bytes on this computer, and how many of them are kept for good. */
  used: number;
  kept: number;
  /** Bytes the disk can still give, without the reserve. */
  free: number;
  /** All files of the space, in bytes. */
  space: number;
  limit: SpaceFolderLimit;
  /** The whole space is kept here. */
  whole: boolean;
  /** «Зберігати весь простір» did not fit, in bytes; null when nothing was refused. */
  refused: { need: number; free: number } | null;
}

/** Many files have left the folder, and the space has lost none of them until this is answered. */
export interface SpaceFolderQuestion {
  group: string;
  /** What the person is asked about; the answer names it. */
  files: number;
  /** The trash of Soty holds those that are already there until this moment, in ms; null: none is. */
  until: number | null;
  /** The name of their folder; null when they lay in several, or in the space itself. */
  folder: string | null;
  /** Catalogues that stay, with their videos. */
  catalogs: number;
}

/**
 * - `replaced` — a catalogue stays on the old video (`item`), the new one lies beside (`newItem`).
 * - `returned` — the server did not let a file go, or somebody else has changed it.
 * - `launched` — a deleted file was in launches.
 */
export const SPACE_FOLDER_NOTICES = ['replaced', 'returned', 'launched'] as const;
export type SpaceFolderNoticeKind = (typeof SPACE_FOLDER_NOTICES)[number];
export const SPACE_FOLDER_REASONS = [
  'catalog',
  'inUse',
  'noRight',
  'changed',
  'person',
  'kept',
  'launched'
] as const;
export type SpaceFolderReason = (typeof SPACE_FOLDER_REASONS)[number];

export interface SpaceFolderNoticeEntry {
  /** The id in the space. */
  item: string;
  name: string;
  reason: SpaceFolderReason;
  /** The catalogues of `inUse`, the launches of `launched`. */
  names: string[];
  newItem: string | null;
  newName: string | null;
}

/** One for each kind, however much has happened. */
export interface SpaceFolderNotice {
  kind: SpaceFolderNoticeKind;
  /** Grows with every entry. */
  number: number;
  entries: SpaceFolderNoticeEntry[];
}

/** Another person signed in to Soty on this computer, and it has one person's folders at a time. */
export const SPACE_FOLDER_GONE_WHYS = ['other-person'] as const;
export type SpaceFolderGoneWhy = (typeof SPACE_FOLDER_GONE_WHYS)[number];

export interface SpaceFolder {
  /** The id of the space. */
  team: string;
  /** Whose folder it is. A page shows nobody the folder of somebody else. */
  person: string;
  /** As the Finder calls it. */
  name: string;
  phase: SpaceFolderPhase;
  /** Of `leaving`, when it was not this person who wanted it. */
  why: SpaceFolderGoneWhy | null;
  listed: number;
  /** null: not known yet. */
  total: number | null;
  connection: SpaceFolderConnection;
  /** Of `offline`: there is a network, and the server answers only with an error. */
  down: boolean;
  /** Since when the connection is what it is, in ms. */
  since: number;
  /** Everything that is not in the space yet, the files with a problem among them. */
  unsent: number;
  /** Every file with a problem, also those past the end of `files`. */
  problems: number;
  /** Those with a problem first, then by their turn; at most `SPACE_FOLDER_FILES`. */
  files: SpaceFolderFile[];
  storage: SpaceFolderStorage;
  /** What comes down by itself waits until the computer is plugged in. */
  power: boolean;
  questions: SpaceFolderQuestion[];
  notices: SpaceFolderNotice[];
}
export const SPACE_FOLDER_FILES = 50;

/** Files that never reached the space lie on this computer until the person has sorted them out. */
export interface SpaceFolderAside {
  team: string;
  person: string;
  files: number;
}

/** A folder that has left without its person, until they turn it on again or have read of it. */
export interface SpaceFolderGone {
  team: string;
  person: string;
  why: SpaceFolderGoneWhy;
  /** Everything had been sent. */
  safe: boolean;
}

/** The whole state of this computer: one event of the stream. */
export interface SpaceFolderBoard {
  version: 1;
  folders: SpaceFolder[];
  aside: SpaceFolderAside[];
  /** An older program does not say it. */
  gone: SpaceFolderGone[];
  /** The last turning on that failed, until the next `prepare`. */
  failed: { team: string; person: string; why: SpaceFolderFailure } | null;
}

/* ── Commands ───────────────────────────────────────────────────────────── */

export type SpaceFolderAct =
  /**
   * In the Finder: the folder, or one file in it. `file` is one that is not sent yet (`files[].id`);
   * `item` is one of the space (`item` or `newItem` of a notice). Never both.
   */
  | { action: 'show'; file?: string }
  | { action: 'show'; item: string }
  | { action: 'show-aside' }
  /** The word of `gone` is read. */
  | { action: 'close-gone' }
  | { action: 'retry'; file: string }
  /** `shown` is the number the person saw. When it is another one by now, nothing is decided. */
  | { action: 'answer'; group: string; answer: 'delete' | 'put-back'; shown: number }
  /** Without `item`: the whole notice, as far as `number`. */
  | { action: 'dismiss'; kind: SpaceFolderNoticeKind; number: number; item?: string }
  | { action: 'limit'; limit: SpaceFolderLimit }
  | { action: 'keep-whole'; on: boolean }
  | { action: 'free-up' }
  /** `sent`: once everything is sent, at once if it is. `aside`: now, and unsent files stay here. */
  | { action: 'turn-off'; when: 'sent' | 'aside' }
  | { action: 'stay' }
  /** The person has pressed «Вийти»: all their folders leave. A session that is lost is not this. */
  | { action: 'sign-out' };
/** `team` is the space of the folder; `sign-out` is about all of them and has none. */
export type SpaceFolderCommand = { person: string } & (
  | ({ team: string } & Exclude<SpaceFolderAct, { action: 'sign-out' }>)
  | Extract<SpaceFolderAct, { action: 'sign-out' }>
);

/* ── Parsing ────────────────────────────────────────────────────────────── */

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const HASH = /^[0-9a-f]{64}$/u;
/** As the server takes it. */
const INSTALLATION = /^[\w.:-]{8,128}$/u;
/** An id of the host's own making; the system's own ids have brackets and slashes in them. */
const KEY = /^[^\s\p{Cc}]{1,256}$/u;
const NAME_LENGTH = 1024;

type Fields = Record<string, unknown>;

const isFields = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const matches = (value: unknown, form: RegExp): value is string =>
  typeof value === 'string' && form.test(value);
const isName = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= NAME_LENGTH;
const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const isOneOf = <T extends string>(value: unknown, list: readonly T[]): value is T =>
  (list as readonly unknown[]).includes(value);

/** Every entry that can be read. One that cannot must not hide the others. */
function each<T>(value: unknown, parse: (entry: Fields) => T | null): T[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(entry => {
    const parsed = isFields(entry) ? parse(entry) : null;
    return parsed === null ? [] : [parsed];
  });
}

export function parseSpaceFolderPrepare(input: unknown): SpaceFolderPrepare | null {
  if (!isFields(input) || !matches(input.team, UUID) || !matches(input.person, UUID)) return null;
  if (input.fresh !== undefined && typeof input.fresh !== 'boolean') return null;
  return { team: input.team, person: input.person, ...(input.fresh ? { fresh: true } : {}) };
}

export function parseSpaceFolderPass(input: unknown): SpaceFolderPass | null {
  if (!isFields(input)) return null;
  const { installation, hostHash, tokenHash } = input;
  return matches(installation, INSTALLATION) && matches(hostHash, HASH) && matches(tokenHash, HASH)
    ? { installation, hostHash, tokenHash }
    : null;
}

export function parseSpaceFolderConnect(input: unknown): SpaceFolderConnect | null {
  if (!isFields(input)) return null;
  const { team, person, space, expiresAt } = input;
  return matches(team, UUID) &&
    matches(person, UUID) &&
    isName(space) &&
    typeof expiresAt === 'string' &&
    Number.isFinite(Date.parse(expiresAt))
    ? { team, person, space, expiresAt }
    : null;
}

function parseAct(input: Fields): SpaceFolderAct | null {
  const { action } = input;
  switch (action) {
    case 'show':
      if (input.item !== undefined)
        return matches(input.item, UUID) && input.file === undefined
          ? { action, item: input.item }
          : null;
      if (input.file === undefined) return { action };
      return matches(input.file, KEY) ? { action, file: input.file } : null;
    case 'retry':
      return matches(input.file, KEY) ? { action, file: input.file } : null;
    case 'answer':
      return matches(input.group, KEY) &&
        isOneOf(input.answer, ['delete', 'put-back']) &&
        isCount(input.shown)
        ? { action, group: input.group, answer: input.answer, shown: input.shown }
        : null;
    case 'dismiss': {
      const { kind, number, item } = input;
      if (!isOneOf(kind, SPACE_FOLDER_NOTICES) || !isCount(number)) return null;
      if (item === undefined) return { action, kind, number };
      return matches(item, UUID) ? { action, kind, number, item } : null;
    }
    case 'limit':
      return isOneOf(input.limit, SPACE_FOLDER_LIMITS) ? { action, limit: input.limit } : null;
    case 'keep-whole':
      return typeof input.on === 'boolean' ? { action, on: input.on } : null;
    case 'turn-off':
      return isOneOf(input.when, ['sent', 'aside']) ? { action, when: input.when } : null;
    case 'show-aside':
    case 'close-gone':
    case 'free-up':
    case 'stay':
    case 'sign-out':
      return { action };
    default:
      return null;
  }
}

export function parseSpaceFolderCommand(input: unknown): SpaceFolderCommand | null {
  if (!isFields(input) || !matches(input.person, UUID)) return null;
  const act = parseAct(input);
  if (!act) return null;
  if (act.action === 'sign-out') return { person: input.person, ...act };
  return matches(input.team, UUID) ? { team: input.team, person: input.person, ...act } : null;
}

function parseFile({ id, name, fraction, problem }: Fields): SpaceFolderFile | null {
  if (!matches(id, KEY) || !isName(name)) return null;
  return {
    id,
    name,
    fraction: typeof fraction === 'number' ? Math.min(1, Math.max(0, fraction)) : null,
    problem: typeof problem === 'string' && problem ? problem : null
  };
}

function parseStorage(input: unknown): SpaceFolderStorage | null {
  if (!isFields(input)) return null;
  const { used, kept, free, space, limit, whole, refused } = input;
  if (!isCount(used) || !isCount(kept) || !isCount(free) || !isCount(space)) return null;
  if (!isOneOf(limit, SPACE_FOLDER_LIMITS) || typeof whole !== 'boolean') return null;
  const no =
    isFields(refused) && isCount(refused.need) && isCount(refused.free)
      ? { need: refused.need, free: refused.free }
      : null;
  return { used, kept, free, space, limit, whole, refused: no };
}

function parseQuestion(input: Fields): SpaceFolderQuestion | null {
  const { group, files, until, folder, catalogs } = input;
  if (!matches(group, KEY) || !isCount(files) || files === 0) return null;
  return {
    group,
    files,
    until: isCount(until) ? until : null,
    folder: isName(folder) ? folder : null,
    catalogs: isCount(catalogs) ? catalogs : 0
  };
}

function parseEntry(input: Fields): SpaceFolderNoticeEntry | null {
  const { item, name, reason, names, newItem, newName } = input;
  if (!matches(item, UUID) || !isName(name)) return null;
  return {
    item,
    name,
    reason: isOneOf(reason, SPACE_FOLDER_REASONS) ? reason : 'kept',
    names: Array.isArray(names) ? names.filter(isName) : [],
    newItem: matches(newItem, UUID) ? newItem : null,
    newName: isName(newName) ? newName : null
  };
}

function parseNotice({ kind, number, entries }: Fields): SpaceFolderNotice | null {
  if (!isOneOf(kind, SPACE_FOLDER_NOTICES) || !isCount(number)) return null;
  const known = each(entries, parseEntry);
  return known.length ? { kind, number, entries: known } : null;
}

function parseFolder(input: Fields): SpaceFolder | null {
  const { team, person, name, phase, listed, total, connection, since, unsent } = input;
  const storage = parseStorage(input.storage);
  if (!matches(team, UUID) || !matches(person, UUID) || !isName(name) || !storage) return null;
  if (!isOneOf(phase, SPACE_FOLDER_PHASES) || !isOneOf(connection, SPACE_FOLDER_CONNECTIONS))
    return null;
  if (!isCount(listed) || !isCount(since) || !isCount(unsent)) return null;
  const files = each(input.files, parseFile).slice(0, SPACE_FOLDER_FILES);
  // The rows are there to be counted, so the number is never less than what they show.
  const problems = Math.max(
    isCount(input.problems) ? input.problems : 0,
    files.filter(file => file.problem).length
  );
  return {
    team,
    person,
    name,
    phase,
    why: isOneOf(input.why, SPACE_FOLDER_GONE_WHYS) ? input.why : null,
    listed,
    total: isCount(total) ? total : null,
    connection,
    down: input.down === true,
    since,
    // A list longer than its own number would say «Усе надіслано» above a file that is not sent.
    unsent: Math.max(unsent, files.length, problems),
    problems,
    files,
    storage,
    power: input.power === true,
    questions: each(input.questions, parseQuestion),
    notices: each(input.notices, parseNotice)
  };
}

function parseAside({ team, person, files }: Fields): SpaceFolderAside | null {
  if (!matches(team, UUID) || !matches(person, UUID) || !isCount(files) || files === 0) return null;
  return { team, person, files };
}

function parseGone({ team, person, why, safe }: Fields): SpaceFolderGone | null {
  if (!matches(team, UUID) || !matches(person, UUID)) return null;
  return isOneOf(why, SPACE_FOLDER_GONE_WHYS) ? { team, person, why, safe: safe === true } : null;
}

/** null: not a state of this version. The page then knows nothing, which is not «no folder here». */
export function parseSpaceFolderBoard(input: unknown): SpaceFolderBoard | null {
  if (!isFields(input) || input.version !== 1 || !Array.isArray(input.folders)) return null;
  const folders = each(input.folders, parseFolder);
  // A folder that cannot be read is not a folder that is not there: the page would offer to turn it on.
  if (folders.length !== input.folders.length) return null;
  const { failed } = input;
  return {
    version: 1,
    folders,
    aside: each(input.aside, parseAside),
    gone: each(input.gone, parseGone),
    failed:
      isFields(failed) && matches(failed.team, UUID) && matches(failed.person, UUID)
        ? {
            team: failed.team,
            person: failed.person,
            why: isOneOf(failed.why, SPACE_FOLDER_FAILURES) ? failed.why : 'unknown'
          }
        : null
  };
}
