import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { EyeOff, Undo2 } from 'lucide-react';
import {
  CATALOG_SHEET_MAX_CHANGES,
  type CatalogSheet,
  type CatalogSheetTypedColumn,
  type CatalogSheetValueProblem,
  type TeamErrorCode
} from '@video-compressor/shared';
import {
  Alert,
  Button,
  IconButton,
  Input,
  Modal,
  Pagination,
  Skeleton,
  Table,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  Textarea
} from '../../components/ui/index';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { useToasts } from '../../components/toast';
import { catalogSheetApi, type CatalogSheetClient } from '../../api/catalog-sheet';
import type { CatalogRegistryRow } from '../../api/team';
import { useI18n, type TranslationKey } from '../../i18n';
import { privateCacheActor } from '../private-cache-scope';
import { teamErrorCodeOf } from '../errors';
import { beginCatalogUiFlow, type CatalogUiFlow } from './analytics';
import {
  EMPTY_SHEET_DRAFT,
  changeCount,
  draftChanges,
  firstProblemRow,
  indexSheet,
  isEdited,
  isRemoved,
  mayRemove,
  problemOf,
  setCell,
  setShown,
  shownValue,
  viewOf,
  type CatalogSheetDraft,
  type DraftView
} from './catalogSheetDraft';
import './catalog-sheet-editor.css';

/**
 * 081: «Редагувати таблицю» — the catalog's products as its sheet holds them, cell by cell.
 *
 * A changed cell, the ID included, is written into the sheet by one «Зберегти»; nothing reaches the
 * sheet before it. The change is one-off: the next update rebuilds every cell (owner, 2026-12-05).
 * «Прибрати» takes a product off sale (`out of stock`); the row stays, pale.
 *
 * A catalog may hold 2 500 products: the window shows a page of them at a time (owner,
 * 2026-12-05: drawing them all hung the page), and nothing walks every row on a change.
 *
 * Nothing here names Google: an R2 space has none, and a Drive space's sheet is just «таблиця».
 */
const COLUMNS: readonly CatalogSheetTypedColumn[] = [
  'id',
  'title',
  'description',
  'price',
  'link',
  'image_link'
];
/** Products on one page of the window. */
export const CATALOG_SHEET_PAGE_SIZE = 100;
const STATUS_POLL_MS = 2000;
const STATUS_POLL_LIMIT_MS = 60_000;

type Load =
  | { state: 'loading' }
  | { state: 'ready'; sheet: CatalogSheet }
  | { state: 'failed'; code: TeamErrorCode | null };
type SaveNote = 'busy' | 'changed' | 'failed' | 'background' | 'many' | null;

const HEADER_KEY: Record<CatalogSheetTypedColumn, TranslationKey> = {
  id: 'catalogSheetId',
  title: 'catalogSheetTitle',
  description: 'catalogSheetDescription',
  price: 'catalogSheetPrice',
  link: 'catalogSheetLink',
  image_link: 'catalogSheetImage'
};
const PROBLEM_KEY: Record<CatalogSheetValueProblem, TranslationKey> = {
  required: 'catalogSheetProblemRequired',
  too_long: 'catalogSheetProblemTooLong',
  price_format: 'catalogSheetProblemPrice',
  url_format: 'catalogSheetProblemUrl',
  line_break: 'catalogSheetProblemLineBreak',
  id_taken: 'catalogSheetProblemIdTaken'
};

export function CatalogSheetEditor({
  teamId,
  row,
  onClose,
  onChanged,
  client = catalogSheetApi
}: {
  teamId: string;
  /** Which catalog and its name: a quick catalog's result row opens it too (owner, 2026-12-05). */
  row: Pick<CatalogRegistryRow, 'catalogId' | 'name'>;
  onClose(): void;
  onChanged(): void;
  client?: CatalogSheetClient;
}) {
  const { t } = useI18n();
  const { push } = useToasts();
  const actor = privateCacheActor();
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [draft, setDraft] = useState<CatalogSheetDraft>(EMPTY_SHEET_DRAFT);
  const [editing, setEditing] = useState<{ row: number; column: CatalogSheetTypedColumn } | null>(
    null
  );
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<SaveNote>(null);
  const [page, setPage] = useState(1);
  const flow = useRef<CatalogUiFlow | null>(null);
  const editId = useRef<string | null>(null);
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
    },
    []
  );

  const read = useCallback(async () => {
    if (!actor) return;
    setLoad({ state: 'loading' });
    setNote(null);
    flow.current?.cancel();
    flow.current = beginCatalogUiFlow('sheet');
    try {
      const sheet = await client.read({ teamId, catalogId: row.catalogId, expectedActorId: actor });
      if (!alive.current) return;
      setDraft(EMPTY_SHEET_DRAFT);
      editId.current = null;
      setPage(1);
      setLoad({ state: 'ready', sheet });
      flow.current.stage('result_visible');
    } catch (error) {
      if (!alive.current) return;
      const code = teamErrorCodeOf(error);
      setLoad({ state: 'failed', code });
      flow.current.fail(code ?? 'READ_FAILED', 'opened');
    }
  }, [actor, client, row.catalogId, teamId]);
  useEffect(() => {
    void read();
  }, [read]);
  useEffect(
    () => () => {
      flow.current?.cancel();
    },
    []
  );

  const sheet = load.state === 'ready' ? load.sheet : null;
  const index = useMemo(() => (sheet ? indexSheet(sheet) : null), [sheet]);
  const view = useMemo(
    () => (sheet && index ? viewOf(sheet, index, draft) : null),
    [sheet, index, draft]
  );
  const changes = changeCount(draft);
  const problemRow = view ? firstProblemRow(draft, view) : null;
  const invalid = problemRow !== null;
  // One save carries at most this many changes; the server refuses more, whatever they say.
  const tooMany = changes > CATALOG_SHEET_MAX_CHANGES;
  const pageCount = sheet ? Math.max(1, Math.ceil(sheet.rows.length / CATALOG_SHEET_PAGE_SIZE)) : 1;
  const problemPage =
    problemRow === null ? null : Math.floor(problemRow / CATALOG_SHEET_PAGE_SIZE) + 1;
  const update = (next: CatalogSheetDraft) => {
    setDraft(next);
    // A different set of changes is a different save.
    editId.current = null;
    if (note === 'failed') setNote(null);
  };

  const finish = (saved: boolean) => {
    flow.current?.complete();
    if (saved) push({ tone: 'success', text: t('catalogSheetSaved') });
    onChanged();
    onClose();
  };

  const save = async () => {
    if (!sheet || !actor || !changes || invalid || tooMany || saving) return;
    setEditing(null);
    setSaving(true);
    setNote(null);
    const id = (editId.current ??= crypto.randomUUID());
    flow.current?.stage('save_requested', undefined, id);
    const list = draftChanges(draft);
    try {
      let receipt = await client.save({
        teamId,
        catalogId: row.catalogId,
        expectedActorId: actor,
        editId: id,
        revision: sheet.revision,
        productCount: sheet.rows.length,
        changes: list
      });
      const started = Date.now();
      // A write whose answer was lost is finished in the background; ask until it says.
      while (receipt.state === 'accepted' && Date.now() - started < STATUS_POLL_LIMIT_MS) {
        await new Promise(resolve => setTimeout(resolve, STATUS_POLL_MS));
        if (!alive.current) return;
        receipt = await client
          .status({ teamId, catalogId: row.catalogId, expectedActorId: actor, editId: id })
          .catch(() => receipt);
      }
      if (!alive.current) return;
      if (receipt.state === 'saved') {
        flow.current?.stage('save_confirmed');
        finish(true);
      } else if (receipt.state === 'accepted') {
        setNote('background');
        flow.current?.stage('stale');
      } else {
        editId.current = null;
        const code = receipt.errorCode;
        setNote(code === 'WRONG_STATE' ? 'busy' : code === 'SOURCE_CHANGED' ? 'changed' : 'failed');
        flow.current?.stage(
          code === 'SOURCE_CHANGED' ? 'conflict' : 'save_requested',
          code ?? 'SAVE_FAILED'
        );
      }
    } catch (error) {
      if (!alive.current) return;
      const code = teamErrorCodeOf(error);
      // A refusal is no save at all: the next press is a new one. Anything else may have been
      // accepted: the same id asks again instead of saving twice.
      if (code === 'WRONG_STATE' || code === 'SOURCE_CHANGED' || code === 'INVALID_INPUT')
        editId.current = null;
      setNote(code === 'WRONG_STATE' ? 'busy' : code === 'SOURCE_CHANGED' ? 'changed' : 'failed');
      flow.current?.stage(
        code === 'SOURCE_CHANGED' ? 'conflict' : 'save_requested',
        code ?? 'SAVE_FAILED'
      );
    } finally {
      if (alive.current) setSaving(false);
    }
  };

  const close = () => {
    if (saving) return;
    flow.current?.cancel();
    onClose();
  };

  const footer = (
    <div className="catalog-sheet-footer">
      {problemPage !== null && problemPage !== page && (
        <Button
          size="sm"
          variant="ghost"
          className="catalog-sheet-problem-page"
          onClick={() => {
            setEditing(null);
            setPage(problemPage);
          }}
        >
          {t('catalogSheetProblemOnPage', { page: String(problemPage) })}
        </Button>
      )}
      <Button variant="ghost" onClick={close} disabled={saving}>
        {note === 'background' ? t('teamClose') : t('teamCancel')}
      </Button>
      <Button
        color="primary"
        loading={saving}
        disabled={!sheet || !changes || invalid || tooMany || sheet.busy || note === 'background'}
        onClick={() => void save()}
      >
        {changes ? t('catalogSheetSaveCount', { count: String(changes) }) : t('catalogSheetSave')}
      </Button>
    </div>
  );

  return (
    <Modal
      nested
      open
      size="full"
      title={row.name}
      onClose={close}
      busy={saving}
      closeOnEscape={!changes && !saving}
      closeOnBackdrop={!changes && !saving}
      className="catalog-sheet-editor"
      footer={footer}
    >
      {load.state === 'loading' && (
        <div className="catalog-sheet-loading" aria-busy="true">
          <Skeleton count={8} label={t('catalogSheetLoading')} />
        </div>
      )}
      {load.state === 'failed' && (
        <Alert
          color="error"
          live="alert"
          title={t(readFailureKey(load.code))}
          action={
            load.code === 'NOT_FOUND' || load.code === 'PERMISSION_DENIED' ? undefined : (
              <Button size="sm" variant="outline" onClick={() => void read()}>
                {t('catalogSheetRetry')}
              </Button>
            )
          }
        />
      )}
      {sheet && (
        <>
          {(sheet.busy || note || tooMany) && (
            <Alert
              className="catalog-sheet-note"
              color={note === 'failed' ? 'error' : note === 'background' ? 'info' : 'warning'}
              live={note ? 'alert' : 'status'}
              title={t(noteKey(note ?? (sheet.busy ? 'busy' : 'many')))}
              action={
                note === 'changed' ? (
                  <Button size="sm" variant="outline" onClick={() => void read()}>
                    {t('catalogSheetReopen')}
                  </Button>
                ) : undefined
              }
            />
          )}
          {view && (
            <SheetTable
              sheet={sheet}
              draft={draft}
              view={view}
              page={Math.min(page, pageCount)}
              editing={editing}
              disabled={saving}
              onEdit={setEditing}
              onDraft={update}
            />
          )}
          <Pagination
            className="catalog-sheet-pagination"
            page={Math.min(page, pageCount)}
            pageCount={pageCount}
            onChange={next => {
              setEditing(null);
              setPage(next);
            }}
            label={t('catalogSheetPages')}
            previousLabel={t('catalogSheetPrevious')}
            nextLabel={t('catalogSheetNext')}
          />
        </>
      )}
    </Modal>
  );
}

function readFailureKey(code: TeamErrorCode | null): TranslationKey {
  if (code === 'NOT_FOUND') return 'catalogSheetGone';
  if (code === 'PERMISSION_DENIED') return 'catalogSheetNoPermission';
  if (code === 'RATE_LIMITED') return 'catalogSheetRateLimited';
  return 'catalogSheetReadFailed';
}

function noteKey(note: SaveNote): TranslationKey {
  if (note === 'busy') return 'catalogSheetBusy';
  if (note === 'changed') return 'catalogSheetChanged';
  if (note === 'background') return 'catalogSheetBackground';
  if (note === 'many') return 'catalogSheetTooMany';
  return 'catalogSheetSaveFailed';
}

function SheetTable({
  sheet,
  draft,
  view,
  page,
  editing,
  disabled,
  onEdit,
  onDraft
}: {
  sheet: CatalogSheet;
  draft: CatalogSheetDraft;
  view: DraftView;
  /** 1-based; the page's products are the only ones drawn. */
  page: number;
  editing: { row: number; column: CatalogSheetTypedColumn } | null;
  disabled: boolean;
  onEdit(cell: { row: number; column: CatalogSheetTypedColumn } | null): void;
  onDraft(draft: CatalogSheetDraft): void;
}) {
  const { t } = useI18n();
  const imageLocked = sheet.kind === 'image';
  const start = (page - 1) * CATALOG_SHEET_PAGE_SIZE;
  const rows = sheet.rows.slice(start, start + CATALOG_SHEET_PAGE_SIZE);
  const scroller = useRef<HTMLDivElement>(null);
  // A new page starts at its top.
  useEffect(() => {
    scroller.current?.scrollTo?.({ top: 0 });
  }, [page]);
  return (
    <div className="catalog-sheet-scroll" ref={scroller}>
      <Table
        size="sm"
        stickyHeader
        label={t('catalogSheetTableLabel')}
        className="catalog-sheet-table"
        columns="var(--catalog-sheet-col-number) var(--catalog-sheet-col-id) minmax(var(--catalog-sheet-col-title), 1.2fr) minmax(var(--catalog-sheet-col-description), 2fr) var(--catalog-sheet-col-price) minmax(var(--catalog-sheet-col-link), 1fr) var(--catalog-sheet-col-image) var(--catalog-sheet-col-action)"
      >
        <TableHeader>
          <TableHeaderCell>№</TableHeaderCell>
          {COLUMNS.map(column => (
            <TableHeaderCell key={column}>{t(HEADER_KEY[column])}</TableHeaderCell>
          ))}
          <TableHeaderCell>
            <span className="visually-hidden">{t('catalogSheetRowActions')}</span>
          </TableHeaderCell>
        </TableHeader>
        {rows.map((_, offset) => {
          const index = start + offset;
          const removed = isRemoved(sheet, draft, index);
          return (
            <TableRow
              key={index}
              className={removed ? 'catalog-sheet-row is-removed' : 'catalog-sheet-row'}
              aria-label={t('catalogSheetRowLabel', { number: String(index + 1) })}
            >
              <TableCell className="catalog-sheet-number">{index + 1}</TableCell>
              {COLUMNS.map(column => (
                <SheetCell
                  key={column}
                  sheet={sheet}
                  draft={draft}
                  view={view}
                  row={index}
                  column={column}
                  locked={removed || disabled || (column === 'image_link' && imageLocked)}
                  editing={editing?.row === index && editing.column === column}
                  onEdit={onEdit}
                  onDraft={onDraft}
                />
              ))}
              <TableCell className="catalog-sheet-action">
                {removed ? (
                  <IconButton
                    size="sm"
                    variant="ghost"
                    label={t('catalogSheetRestore')}
                    disabled={disabled}
                    onClick={() => onDraft(setShown(sheet, draft, index, true))}
                  >
                    <Undo2 size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                  </IconButton>
                ) : (
                  <IconButton
                    size="sm"
                    variant="ghost"
                    className="catalog-sheet-remove"
                    label={t('catalogSheetRemove')}
                    title={
                      mayRemove(sheet, draft, view, index)
                        ? t('catalogSheetRemoveHint')
                        : t('catalogSheetRemoveLast')
                    }
                    disabled={disabled || !mayRemove(sheet, draft, view, index)}
                    onClick={() => onDraft(setShown(sheet, draft, index, false))}
                  >
                    <EyeOff size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                  </IconButton>
                )}
              </TableCell>
            </TableRow>
          );
        })}
      </Table>
    </div>
  );
}

function SheetCell({
  sheet,
  draft,
  view,
  row,
  column,
  locked,
  editing,
  onEdit,
  onDraft
}: {
  sheet: CatalogSheet;
  draft: CatalogSheetDraft;
  view: DraftView;
  row: number;
  column: CatalogSheetTypedColumn;
  locked: boolean;
  editing: boolean;
  onEdit(cell: { row: number; column: CatalogSheetTypedColumn } | null): void;
  onDraft(draft: CatalogSheetDraft): void;
}) {
  const { t } = useI18n();
  const value = shownValue(sheet, draft, row, column);
  const edited = isEdited(draft, row, column);
  const problem = problemOf(draft, view, row, column);
  const label = t('catalogSheetCellLabel', {
    column: t(HEADER_KEY[column]),
    number: String(row + 1)
  });
  const className = [
    'catalog-sheet-cell',
    `is-${column.replace('_', '-')}`,
    edited ? 'is-edited' : '',
    problem ? 'is-invalid' : ''
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <TableCell className={className}>
      {editing ? (
        <CellField
          label={label}
          initial={value}
          multiline={column === 'description'}
          onDone={text => {
            if (text !== null) onDraft(setCell(sheet, draft, row, column, text));
            onEdit(null);
          }}
        />
      ) : (
        <Button
          variant="ghost"
          color="neutral"
          size="sm"
          className="catalog-sheet-value"
          aria-label={label}
          disabled={locked}
          onClick={() => onEdit({ row, column })}
        >
          {column === 'image_link' && value ? (
            <img className="catalog-sheet-thumb" src={value} alt="" loading="lazy" />
          ) : (
            <span className="catalog-sheet-text">{value}</span>
          )}
        </Button>
      )}
      {problem && <span className="catalog-sheet-problem">{t(PROBLEM_KEY[problem])}</span>}
    </TableCell>
  );
}

/**
 * The cell being typed into. It starts from what the cell shows and ends once: Enter or leaving it
 * keeps the text, Escape drops it (a blur that follows Escape changes nothing). A description may
 * hold line breaks, so there Enter is a new line and ⌘/Ctrl+Enter keeps the text.
 */
function CellField({
  label,
  initial,
  multiline,
  onDone
}: {
  label: string;
  initial: string;
  multiline: boolean;
  onDone(text: string | null): void;
}) {
  const [text, setText] = useState(initial);
  const done = useRef(false);
  const finish = (value: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(value);
  };
  const keys = (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      finish(null);
    } else if (event.key === 'Enter' && (!multiline || event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      finish(text);
    }
  };
  return multiline ? (
    <Textarea
      autoFocus
      aria-label={label}
      value={text}
      rows={4}
      onChange={event => setText(event.target.value)}
      onKeyDown={keys}
      onBlur={() => finish(text)}
    />
  ) : (
    <Input
      autoFocus
      size="sm"
      aria-label={label}
      value={text}
      onChange={event => setText(event.target.value)}
      onKeyDown={keys}
      onBlur={() => finish(text)}
    />
  );
}
