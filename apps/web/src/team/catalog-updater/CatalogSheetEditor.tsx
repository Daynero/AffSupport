import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { EyeOff, Undo2 } from 'lucide-react';
import type {
  CatalogSheet,
  CatalogSheetTypedColumn,
  CatalogSheetValueProblem,
  TeamErrorCode
} from '@video-compressor/shared';
import {
  Alert,
  Button,
  IconButton,
  Input,
  Modal,
  Skeleton,
  Table,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  Textarea,
  Tooltip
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
  hasProblems,
  isEdited,
  isPinned,
  isRemoved,
  mayRemove,
  pinOf,
  problemOf,
  revertCell,
  setCell,
  setShown,
  shownValue,
  type CatalogSheetDraft
} from './catalogSheetDraft';
import './catalog-sheet-editor.css';

/**
 * 081: «Редагувати таблицю» — the catalog's products as its sheet holds them, cell by cell.
 *
 * A changed cell is pinned: updates write the person's value into it until the faint mark beside
 * it is pressed. «Прибрати» takes a product off sale (`out of stock`); the row stays, pale. One
 * «Зберегти» writes everything at once; nothing reaches the sheet before it.
 *
 * Nothing here names Google: an R2 space has none, and a Drive space's sheet is just «таблиця».
 */
const COLUMNS: readonly CatalogSheetTypedColumn[] = [
  'title',
  'description',
  'price',
  'link',
  'image_link'
];
const STATUS_POLL_MS = 2000;
const STATUS_POLL_LIMIT_MS = 60_000;

type Load =
  | { state: 'loading' }
  | { state: 'ready'; sheet: CatalogSheet }
  | { state: 'failed'; code: TeamErrorCode | null };
type SaveNote = 'busy' | 'changed' | 'failed' | 'background' | null;

const HEADER_KEY: Record<CatalogSheetTypedColumn, TranslationKey> = {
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
  line_break: 'catalogSheetProblemLineBreak'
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
  const changes = changeCount(draft);
  const invalid = hasProblems(draft);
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
    if (!sheet || !actor || !changes || invalid || saving) return;
    setEditing(null);
    setSaving(true);
    setNote(null);
    const id = (editId.current ??= crypto.randomUUID());
    flow.current?.stage('save_requested', undefined, id);
    const { changes: list, current } = draftChanges(sheet, draft);
    try {
      let receipt = await client.save({
        teamId,
        catalogId: row.catalogId,
        expectedActorId: actor,
        editId: id,
        revision: sheet.revision,
        productCount: sheet.rows.length,
        changes: list,
        current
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
      <span className="catalog-sheet-footer-note">{t('catalogSheetPinnedNote')}</span>
      <Button variant="ghost" onClick={close} disabled={saving}>
        {note === 'background' ? t('teamClose') : t('teamCancel')}
      </Button>
      <Button
        color="primary"
        loading={saving}
        disabled={!sheet || !changes || invalid || sheet.busy || note === 'background'}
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
          {(sheet.busy || note) && (
            <Alert
              className="catalog-sheet-note"
              color={note === 'failed' ? 'error' : note === 'background' ? 'info' : 'warning'}
              live={note ? 'alert' : 'status'}
              title={t(noteKey(sheet.busy && !note ? 'busy' : note))}
              action={
                note === 'changed' ? (
                  <Button size="sm" variant="outline" onClick={() => void read()}>
                    {t('catalogSheetReopen')}
                  </Button>
                ) : undefined
              }
            />
          )}
          <SheetTable
            sheet={sheet}
            draft={draft}
            editing={editing}
            disabled={saving}
            onEdit={setEditing}
            onDraft={update}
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
  return 'catalogSheetSaveFailed';
}

function SheetTable({
  sheet,
  draft,
  editing,
  disabled,
  onEdit,
  onDraft
}: {
  sheet: CatalogSheet;
  draft: CatalogSheetDraft;
  editing: { row: number; column: CatalogSheetTypedColumn } | null;
  disabled: boolean;
  onEdit(cell: { row: number; column: CatalogSheetTypedColumn } | null): void;
  onDraft(draft: CatalogSheetDraft): void;
}) {
  const { t } = useI18n();
  const imageLocked = sheet.kind === 'image';
  return (
    <div className="catalog-sheet-scroll">
      <Table
        size="sm"
        stickyHeader
        label={t('catalogSheetTableLabel')}
        className="catalog-sheet-table"
        columns="var(--catalog-sheet-col-number) var(--catalog-sheet-col-id) minmax(var(--catalog-sheet-col-title), 1.2fr) minmax(var(--catalog-sheet-col-description), 2fr) var(--catalog-sheet-col-price) minmax(var(--catalog-sheet-col-link), 1fr) var(--catalog-sheet-col-image) var(--catalog-sheet-col-action)"
      >
        <TableHeader>
          <TableHeaderCell>№</TableHeaderCell>
          <TableHeaderCell>ID</TableHeaderCell>
          {COLUMNS.map(column => (
            <TableHeaderCell key={column}>{t(HEADER_KEY[column])}</TableHeaderCell>
          ))}
          <TableHeaderCell>
            <span className="visually-hidden">{t('catalogSheetRowActions')}</span>
          </TableHeaderCell>
        </TableHeader>
        {sheet.rows.map((product, index) => {
          const removed = isRemoved(sheet, draft, index);
          return (
            <TableRow
              key={index}
              className={removed ? 'catalog-sheet-row is-removed' : 'catalog-sheet-row'}
              aria-label={t('catalogSheetRowLabel', { number: String(index + 1) })}
            >
              <TableCell className="catalog-sheet-number">{index + 1}</TableCell>
              <TableCell className="catalog-sheet-id" title={product.id}>
                {product.id}
              </TableCell>
              {COLUMNS.map(column => (
                <SheetCell
                  key={column}
                  sheet={sheet}
                  draft={draft}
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
                      mayRemove(sheet, draft, index)
                        ? t('catalogSheetRemoveHint')
                        : t('catalogSheetRemoveLast')
                    }
                    disabled={disabled || !mayRemove(sheet, draft, index)}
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
  row,
  column,
  locked,
  editing,
  onEdit,
  onDraft
}: {
  sheet: CatalogSheet;
  draft: CatalogSheetDraft;
  row: number;
  column: CatalogSheetTypedColumn;
  locked: boolean;
  editing: boolean;
  onEdit(cell: { row: number; column: CatalogSheetTypedColumn } | null): void;
  onDraft(draft: CatalogSheetDraft): void;
}) {
  const { t } = useI18n();
  const value = shownValue(sheet, draft, row, column);
  const pinned = isPinned(sheet, draft, row, column);
  const edited = isEdited(draft, row, column);
  const problem = problemOf(draft, row, column);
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
        <button
          type="button"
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
        </button>
      )}
      {pinned && !editing && (
        <Tooltip asChild label={t('catalogSheetPinnedHint')}>
          <button
            type="button"
            className="catalog-sheet-pin"
            aria-label={t('catalogSheetRevert', { column: t(HEADER_KEY[column]) })}
            disabled={locked}
            onClick={() => onDraft(revertCell(sheet, draft, row, column))}
          />
        </Tooltip>
      )}
      {!pinned && pinOf(sheet, row, column) && edited && !editing && (
        <span className="catalog-sheet-reverted">{t('catalogSheetAutomatic')}</span>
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
