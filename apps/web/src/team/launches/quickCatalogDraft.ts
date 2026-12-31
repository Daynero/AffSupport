import {
  isRecord,
  type CatalogVideoPublicationRequest,
  type LaunchCreative,
  type LaunchCreativeKind
} from '@video-compressor/shared';

/**
 * The table of the quick launch, kept until its catalogs are made.
 *
 * It lived only in the window: Esc, «Back», a reload or a crashed tab threw away thirty filled
 * rows without a word. Now every change is written to this browser, per space and person, and
 * the next opening finds the rows where they were left.
 *
 *  - `rows`   — the table on the form;
 *  - `parked` — rows set aside: an earlier unfinished table while a new selection fills the
 *               form, what «Clear» took away, the links past a hundred rows, what a finished
 *               batch could not make;
 *  - `sent`   — the tables that went out, until every catalog of theirs is made: canceled or
 *               failed, their rows are wanted again;
 *  - `done`   — marks of rows already made or under way, for another tab that still shows them.
 *
 * Several tabs keep one draft. A window therefore never writes the whole of it: it changes the
 * rows it knows (`keepWindow`) and leaves the others where they are.
 */
export interface QuickCatalogDraftRow {
  /** The row's own, the same in the form, here and in every tab. */
  id: string;
  sourceLink: string;
  kind: LaunchCreativeKind | null;
  creatives: LaunchCreative[];
  /** When the videos were to appear, if not at once: a returned row must not publish now. */
  schedule?: QuickCatalogSchedule;
  /** The task whose file it was started from: the batch it goes out with is that task's work. */
  taskId?: string;
}
export type QuickCatalogSchedule = Extract<CatalogVideoPublicationRequest, { mode: 'scheduled' }>;
export interface QuickCatalogSentTable {
  key: string;
  rows: QuickCatalogDraftRow[];
  /** What its rows are known by, by ordinal: all that is kept where there was no room for them. */
  marks?: string[];
  /** The server has answered for it. */
  accepted: boolean;
  /** When it was last sent. */
  at: number;
  /** Ordinals the person took out of the batch: nobody wants them back. */
  out?: number[];
  /**
   * Ordinals already given back to the form, while another row of the batch can still be taken up
   * by the server («Retry»). A row is in one place at a time: with the batch or with the form.
   */
  back?: number[];
}
export interface QuickCatalogDraft {
  rows: QuickCatalogDraftRow[];
  parked: QuickCatalogDraftRow[];
  sent: QuickCatalogSentTable[];
  done: string[];
}

const VERSION = 2;
/** A month-old table points at videos and schedules nobody remembers. */
const KEPT_MS = 30 * 24 * 60 * 60 * 1000;
/**
 * What one list is asked to hold at most: twenty full tables. The tables under way have no limit
 * of their own: each leaves when the server has settled it, and the eleventh used to push the
 * oldest out without a word, with the rows it could not make.
 */
const ROWS_KEPT = 2_000;
const DONE_KEPT = 1_000;

/** The draft changed in this tab, outside the window (`storage` speaks only of other tabs). */
export const DRAFT_CHANGED = 'soty:quick-catalog-draft';
export const quickCatalogDraftKey = (teamId: string, actorId: string) =>
  `soty.quick-catalog-draft.${teamId}.${actorId}`;
const empty = (): QuickCatalogDraft => ({ rows: [], parked: [], sent: [], done: [] });

function parseSchedule(value: unknown): QuickCatalogSchedule | null {
  return isRecord(value) &&
    value.mode === 'scheduled' &&
    ['dueAt', 'localDateTime', 'timeZone', 'resolvedOffset'].every(
      key => typeof value[key] === 'string'
    )
    ? (value as unknown as QuickCatalogSchedule)
    : null;
}

function parseRows(value: unknown): QuickCatalogDraftRow[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, ROWS_KEPT).flatMap(row => {
    if (!isRecord(row) || typeof row.sourceLink !== 'string') return [];
    const creatives = (Array.isArray(row.creatives) ? row.creatives : []).flatMap(item =>
      isRecord(item) && typeof item.materialId === 'string' && typeof item.alias === 'string'
        ? [
            {
              materialId: item.materialId,
              alias: item.alias,
              copies:
                typeof item.copies === 'number' &&
                Number.isSafeInteger(item.copies) &&
                item.copies > 0
                  ? item.copies
                  : 1,
              pinned: typeof item.pinned === 'number' ? item.pinned : null
            }
          ]
        : []
    );
    if (!row.sourceLink.trim() && !creatives.length) return [];
    const schedule = parseSchedule(row.schedule);
    return [
      {
        id: typeof row.id === 'string' && row.id ? row.id : crypto.randomUUID(),
        sourceLink: row.sourceLink,
        kind: row.kind === 'video' || row.kind === 'image' ? row.kind : null,
        creatives,
        ...(schedule ? { schedule } : {}),
        ...(typeof row.taskId === 'string' && row.taskId ? { taskId: row.taskId } : {})
      }
    ];
  });
}

const parseOrdinals = (value: unknown) =>
  (Array.isArray(value) ? value : []).filter((ordinal): ordinal is number =>
    Number.isInteger(ordinal)
  );

const parseMarks = (value: unknown) =>
  (Array.isArray(value) ? value : []).filter((mark): mark is string => typeof mark === 'string');

function parseSent(value: unknown): QuickCatalogSentTable[] {
  return (Array.isArray(value) ? value : []).flatMap(table => {
    if (!isRecord(table) || typeof table.key !== 'string') return [];
    const rows = parseRows(table.rows);
    const marks = parseMarks(table.marks);
    return rows.length || marks.length
      ? [
          {
            key: table.key,
            rows,
            ...(marks.length ? { marks } : {}),
            accepted: table.accepted === true,
            at: typeof table.at === 'number' ? table.at : 0,
            ...(Array.isArray(table.out) ? { out: parseOrdinals(table.out) } : {}),
            ...(Array.isArray(table.back) ? { back: parseOrdinals(table.back) } : {})
          }
        ]
      : [];
  });
}

export function readQuickCatalogDraft(teamId: string, actorId: string): QuickCatalogDraft {
  try {
    const stored: unknown = JSON.parse(
      localStorage.getItem(quickCatalogDraftKey(teamId, actorId)) ?? 'null'
    );
    if (
      !isRecord(stored) ||
      stored.version !== VERSION ||
      typeof stored.at !== 'number' ||
      Date.now() - stored.at > KEPT_MS
    )
      return empty();
    return {
      rows: parseRows(stored.rows),
      parked: parseRows(stored.parked),
      sent: parseSent(stored.sent),
      done: parseMarks(stored.done)
    };
  } catch {
    return empty();
  }
}

/**
 * Read, change, write in one step: what another tab wrote meanwhile is changed, not undone.
 * False when the browser would not keep it. The same draft back means nothing to write.
 */
export function changeQuickCatalogDraft(
  teamId: string,
  actorId: string,
  change: (draft: QuickCatalogDraft) => QuickCatalogDraft
): boolean {
  const key = quickCatalogDraftKey(teamId, actorId);
  const stored = readQuickCatalogDraft(teamId, actorId);
  const draft = change(stored);
  if (draft === stored) return true;
  try {
    if (!draft.rows.length && !draft.parked.length && !draft.sent.length && !draft.done.length)
      localStorage.removeItem(key);
    else
      localStorage.setItem(
        key,
        JSON.stringify({
          version: VERSION,
          at: Date.now(),
          rows: draft.rows,
          parked: draft.parked,
          sent: draft.sent,
          done: draft.done.slice(-DONE_KEPT)
        })
      );
    return true;
  } catch {
    // Storage is full or closed: the form still holds the table while it is open.
    return false;
  }
}

/**
 * A row and what it held when it went out: edited since, it is other work and stays. The copies
 * are not in it — the form deals them out anew.
 */
export function markOf(row: QuickCatalogDraftRow): string {
  const text = JSON.stringify([
    row.sourceLink.trim(),
    row.creatives.map(creative => creative.materialId)
  ]);
  let hash = 0;
  for (let at = 0; at < text.length; at++) hash = (hash * 31 + text.charCodeAt(at)) | 0;
  return `${row.id}:${hash}`;
}

/** Marks of rows made that the browser had no room to write down: this page's own memory. */
const madeUnwritten = new Set<string>();

export const marksOf = (table: QuickCatalogSentTable | undefined): string[] =>
  table ? (table.marks ?? table.rows.map(markOf)) : [];

/** The table sent under `key`, while the draft still keeps it. */
export const sentTable = (draft: QuickCatalogDraft, key: string | null) =>
  draft.sent.find(table => table.key === key);

/** The rows a table still answers for, with their ordinals: without those given back. */
const heldBy = (table: QuickCatalogSentTable) =>
  marksOf(table)
    .map((mark, index) => ({ mark, row: table.rows[index], ordinal: index + 1 }))
    .filter(({ ordinal }) => !table.back?.includes(ordinal));

/**
 * Rows of a table under way that an earlier batch turned out to have made: canceled, it said so
 * only after they had gone into this one. By ordinal, and by the row's own id.
 */
export function madeBefore(draft: QuickCatalogDraft, key: string) {
  const table = sentTable(draft, key);
  const done = new Set([...draft.done, ...madeUnwritten]);
  const made = table ? heldBy(table).filter(({ mark }) => done.has(mark)) : [];
  return {
    ordinals: new Set(made.map(({ ordinal }) => ordinal)),
    ids: new Set(made.map(({ mark }) => mark.slice(0, mark.lastIndexOf(':'))))
  };
}

/** The same table without some of its rows, under a key the server has not seen. */
export function shortenSentTable(
  draft: QuickCatalogDraft,
  key: string,
  out: ReadonlySet<number>,
  newKey: string
): QuickCatalogDraft {
  const left = (_: unknown, index: number) => !out.has(index + 1);
  return {
    ...draft,
    sent: draft.sent.flatMap(table => {
      if (table.key !== key) return [table];
      const rows = table.rows.filter(left);
      const marks = table.marks?.filter(left);
      return rows.length || marks?.length
        ? [{ key: newKey, rows, ...(marks ? { marks } : {}), accepted: false, at: Date.now() }]
        : [];
    })
  };
}

/** Whether a row on some form has already gone out, from this tab or another. */
export function takenRows(draft: QuickCatalogDraft): (row: QuickCatalogDraftRow) => boolean {
  const marks = new Set([
    ...draft.done,
    ...madeUnwritten,
    ...draft.sent.flatMap(table => heldBy(table).map(({ mark }) => mark))
  ]);
  return row => marks.has(markOf(row));
}

/**
 * What a window writes: its own rows as they are now. A row it knew and no longer has was taken
 * out here and goes; one it never knew is another tab's and stays.
 */
export function keepWindow(
  draft: QuickCatalogDraft,
  own: Pick<QuickCatalogDraft, 'rows' | 'parked'>,
  known: ReadonlySet<string>
): QuickCatalogDraft {
  const mine = new Set([...own.rows, ...own.parked].map(row => row.id));
  const taken = takenRows(draft);
  const others = (row: QuickCatalogDraftRow) => !mine.has(row.id) && !known.has(row.id);
  return {
    ...draft,
    rows: [...own.rows.filter(row => !taken(row)), ...draft.rows.filter(others)],
    parked: [...own.parked.filter(row => !taken(row)), ...draft.parked.filter(others)]
  };
}

/** A table goes out: from the form to the tables under way, before the request leaves. */
export function sendTable(
  draft: QuickCatalogDraft,
  key: string,
  rows: QuickCatalogDraftRow[]
): QuickCatalogDraft {
  const out = new Set(rows.map(row => row.id));
  const stays = (row: QuickCatalogDraftRow) => !out.has(row.id);
  return {
    ...draft,
    rows: draft.rows.filter(stays),
    parked: draft.parked.filter(stays),
    sent: [
      { key, rows, accepted: false, at: Date.now() },
      ...draft.sent.filter(table => table.key !== key)
    ]
  };
}

/**
 * The browser had no room for the table under way. Its rows leave the form all the same, for less
 * room than they took: left there, the next opening offered them again and they were made twice.
 * The marks stay with the batch, so a row it gives back is wanted again.
 */
export function sendTableBriefly(
  draft: QuickCatalogDraft,
  key: string,
  rows: QuickCatalogDraftRow[]
): QuickCatalogDraft {
  const next = sendTable(draft, key, rows);
  return {
    ...next,
    sent: next.sent.map(table =>
      table.key === key ? { ...table, rows: [], marks: rows.map(markOf) } : table
    )
  };
}

/** The server has the batch, it was sent once more, or a row was taken out of it. */
export function noteSentTable(
  draft: QuickCatalogDraft,
  key: string,
  change: Partial<Pick<QuickCatalogSentTable, 'accepted' | 'at' | 'out'>>
): QuickCatalogDraft {
  const known = sentTable(draft, key);
  if (!known || (change.accepted && known.accepted && Object.keys(change).length === 1))
    return draft;
  return {
    ...draft,
    sent: draft.sent.map(table => (table.key === key ? { ...table, ...change } : table))
  };
}

/**
 * A table is under way no more. The rows `wanted` names (by ordinal) are the person's again,
 * on the form or beside it; the rest are made and marked so. While the server can still take up
 * one of its rows (`kept`), the table stays for the sake of that one: given to the form as well,
 * the row was sent anew and then retried, and the person got the same catalog twice.
 */
export function endSentTable(
  draft: QuickCatalogDraft,
  key: string,
  wanted: (ordinal: number) => boolean,
  to: 'rows' | 'parked' = 'parked',
  kept: (ordinal: number) => boolean = () => false
): QuickCatalogDraft {
  const table = sentTable(draft, key);
  if (!table) return draft;
  const held = heldBy(table);
  const stays = held.some(({ ordinal }) => kept(ordinal));
  const goesBack = held.filter(({ ordinal }) => wanted(ordinal) && !kept(ordinal));
  if (stays && !goesBack.length) return draft;
  // Kept by its marks alone, a table has no rows to give: the window that holds them does.
  const back = goesBack.flatMap(({ row }) => (row ? [row] : []));
  const given = new Set(goesBack.map(({ ordinal }) => ordinal));
  const ids = new Set(back.map(row => row.id));
  const list = [...back, ...draft[to].filter(row => !ids.has(row.id))];
  if (stays) {
    return {
      ...draft,
      [to]: list,
      sent: draft.sent.map(candidate =>
        candidate === table ? { ...table, back: [...(table.back ?? []), ...given] } : candidate
      )
    };
  }
  return {
    ...draft,
    [to]: list,
    sent: draft.sent.filter(candidate => candidate !== table),
    done: [
      ...draft.done,
      ...held.filter(({ ordinal }) => !given.has(ordinal)).map(({ mark }) => mark)
    ]
  };
}

interface BatchAnswer {
  canceled: boolean;
  rows: readonly { ordinal: number; state: string; retry?: unknown; retryPictures?: unknown }[];
}
/** Nothing of the batch is being made any more. */
export const batchSettled = (batch: BatchAnswer) =>
  batch.canceled || batch.rows.every(row => ['ready', 'failed', 'canceled'].includes(row.state));

/** A failed row the server can still take up. */
export const rowRetryable = (row: BatchAnswer['rows'][number]): boolean =>
  row.state === 'failed' && (row.retry === true || row.retryPictures === true);

/** Rows the server stopped and can still take up: «Retry» stands at them, in the batch. */
export const retryableRows =
  (batch: BatchAnswer) =>
  (ordinal: number): boolean =>
    !batch.canceled && batch.rows.some(row => row.ordinal === ordinal && rowRetryable(row));

/** Which rows of a settled batch have no catalog and were not given up by the person. */
export function unmadeRows(
  batch: BatchAnswer,
  out: readonly number[] = []
): (ordinal: number) => boolean {
  return ordinal => {
    const row = batch.rows.find(candidate => candidate.ordinal === ordinal);
    // The server answers a canceled batch without its rows: only this side knows which the person
    // had taken out.
    if (!row) return !out.includes(ordinal);
    if (row.state === 'ready') return false;
    return row.state === 'failed' || (batch.canceled && !out.includes(ordinal));
  };
}

/**
 * The server settled the batch — made, failed or fenced: what has no catalog waits beside the
 * form. A window that already took its rows back left no table here: `takenBack` marks what it took,
 * and a row the server made after all leaves the form, or its catalog would be made twice.
 */
export function releaseSentTable(
  teamId: string,
  actorId: string,
  key: string,
  batch: BatchAnswer,
  takenBack: readonly string[] = []
): void {
  let released = false;
  let made: string[] = [];
  const written = changeQuickCatalogDraft(teamId, actorId, draft => {
    const table = sentTable(draft, key);
    made = table
      ? []
      : takenBack.filter((_, index) =>
          batch.rows.some(row => row.ordinal === index + 1 && row.state === 'ready')
        );
    released = made.length > 0;
    if (made.length) {
      const next = { ...draft, done: [...draft.done, ...made] };
      const stays = (row: QuickCatalogDraftRow) => !takenRows(next)(row);
      return { ...next, rows: draft.rows.filter(stays), parked: draft.parked.filter(stays) };
    }
    const next = endSentTable(
      draft,
      key,
      unmadeRows(batch, table?.out),
      'parked',
      retryableRows(batch)
    );
    released ||= next !== draft;
    return next;
  });
  if (!written) for (const mark of made) madeUnwritten.add(mark);
  if (released) window.dispatchEvent(new Event(DRAFT_CHANGED));
}
