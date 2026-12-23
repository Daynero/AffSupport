import type { LaunchCreative, LaunchCreativeKind } from '@video-compressor/shared';

/**
 * The table of the quick launch, kept until the server has it.
 *
 * It lived only in the window: Esc, «Back», a reload or a crashed tab threw away thirty filled
 * rows without a word. Now every change is written to this browser, per space and person, and
 * the next opening finds the rows where they were left.
 *
 *  - `rows`   — the table on the form;
 *  - `parked` — rows set aside: an earlier unfinished table while a new selection fills the
 *               form, what «Clear» took away, the links past a hundred rows;
 *  - `sent`   — a table under way: it leaves only when the server says it has the batch.
 */
export interface QuickCatalogDraftRow {
  sourceLink: string;
  kind: LaunchCreativeKind | null;
  creatives: LaunchCreative[];
}
export interface QuickCatalogDraft {
  rows: QuickCatalogDraftRow[];
  parked: QuickCatalogDraftRow[];
  sent: { key: string; rows: QuickCatalogDraftRow[] } | null;
}

const VERSION = 1;
/** A month-old table points at videos and schedules nobody remembers. */
const KEPT_MS = 30 * 24 * 60 * 60 * 1000;
/** What the browser is asked to hold at most: a few full tables. */
const ROWS_KEPT = 500;

const keyOf = (teamId: string, actorId: string) => `soty.quick-catalog-draft.${teamId}.${actorId}`;
const empty = (): QuickCatalogDraft => ({ rows: [], parked: [], sent: null });

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function parseRows(value: unknown): QuickCatalogDraftRow[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, ROWS_KEPT).flatMap(row => {
    if (!isObject(row) || typeof row.sourceLink !== 'string') return [];
    const creatives = (Array.isArray(row.creatives) ? row.creatives : []).flatMap(item =>
      isObject(item) && typeof item.materialId === 'string' && typeof item.alias === 'string'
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
    return [
      {
        sourceLink: row.sourceLink,
        kind: row.kind === 'video' || row.kind === 'image' ? row.kind : null,
        creatives
      }
    ];
  });
}

export function readQuickCatalogDraft(teamId: string, actorId: string): QuickCatalogDraft {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(keyOf(teamId, actorId)) ?? 'null');
    if (
      !isObject(stored) ||
      stored.version !== VERSION ||
      typeof stored.at !== 'number' ||
      Date.now() - stored.at > KEPT_MS
    )
      return empty();
    const sentRows = isObject(stored.sent) ? parseRows(stored.sent.rows) : [];
    return {
      rows: parseRows(stored.rows),
      parked: parseRows(stored.parked),
      sent:
        isObject(stored.sent) && typeof stored.sent.key === 'string' && sentRows.length
          ? { key: stored.sent.key, rows: sentRows }
          : null
    };
  } catch {
    return empty();
  }
}

export function writeQuickCatalogDraft(
  teamId: string,
  actorId: string,
  draft: QuickCatalogDraft
): void {
  try {
    if (!draft.rows.length && !draft.parked.length && !draft.sent)
      localStorage.removeItem(keyOf(teamId, actorId));
    else
      localStorage.setItem(
        keyOf(teamId, actorId),
        JSON.stringify({ version: VERSION, at: Date.now(), ...draft })
      );
  } catch {
    // Storage is full or closed: the form still holds the table while it is open.
  }
}

/** The server has the batch: its table is a draft no more, whoever is still on screen. */
export function settleSentDraft(teamId: string, actorId: string, key: string): void {
  const draft = readQuickCatalogDraft(teamId, actorId);
  if (draft.sent?.key === key) writeQuickCatalogDraft(teamId, actorId, { ...draft, sent: null });
}
