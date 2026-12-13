import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import {
  ClipboardList,
  FileText,
  FolderOpen,
  History,
  ListChecks,
  Search,
  UserRound
} from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { Modal } from '../../components/Modal';
import { EmptyState, Input, Spinner } from '../../components/ui/index';
import { useI18n, type TranslationKey } from '../../i18n';
import type {
  MaterialCategory,
  TeamMaterialRowKind,
  TeamTaskStatus
} from '@video-compressor/shared';
import { KindIcon } from '../explorer/KindIcon';
import { CATEGORY_LABEL } from '../explorer/rowKinds';
import { formatSize } from '../../format';
import { taskStatusLabel } from '../tasks/TaskStatusControl';
import { MaterialTagChips } from '../labels/MaterialTagChips';

/**
 * One way in, to anything (024, US6).
 *
 * The workspace had four search fields — the folder's, the catalog's, the
 * board's tag filter, the accounts list — and none of them reached past the
 * screen it was on. Finding a task by name meant going to Tasks first; finding
 * a file meant going to Files first; and the thing you were looking for was
 * quite often the reason you wanted to go there at all.
 *
 * This asks once. Results are grouped by what they are, the first is chosen so
 * Enter always does something, and the arrows walk the whole list across group
 * boundaries — a person typing three letters is not thinking in sections.
 *
 * ## Never in the way
 *
 * The field is never disabled and never waits. A search that has not come back
 * leaves the previous answers on screen with a quiet spinner beside the field,
 * because a list that empties itself while you type is a list that makes you
 * stop typing.
 */

/** `query` is a search used lately: choosing it puts its words back in the field. */
export type PaletteKind = 'material' | 'folder' | 'task' | 'account' | 'query';

export interface PaletteResult {
  id: string;
  kind: PaletteKind;
  /** Offered because it was opened lately, not because it matched (024). */
  recent?: boolean;
  /**
   * A remembered search (search rework, 2026-10): choosing it fills the field
   * with these words instead of going anywhere.
   */
  fill?: string;
  name: string;
  /** A file or folder's tags (081): read from here, or from the links when `labels` is absent. */
  tagged?: { teamId: string; materialId: string; labels?: readonly string[] };
  /** Where it lives, or what it is about — one line, never two. */
  hint?: string;
  /**
   * The facts a hint is made of, in the result's own terms (024, benchmarked
   * on Raycast and Linear, where every row says what it is on its right). The
   * palette words them; the search that found them does not need a dictionary.
   */
  facts?: {
    category?: MaterialCategory | null;
    sizeBytes?: number | null;
    status?: TeamTaskStatus;
    /** A video's product catalog sheet: said as one, not as a spreadsheet file. */
    catalog?: boolean;
    /** The folder a file is in, top down. */
    path?: string;
  };
  run: () => void;
}

const KIND_ICON: Record<PaletteKind, typeof FileText> = {
  material: FileText,
  folder: FolderOpen,
  // A task, not the act of making one: the plus belonged to "create".
  task: ListChecks,
  account: UserRound,
  query: History
};

const KIND_HEADING: Record<PaletteKind, TranslationKey> = {
  material: 'paletteGroupMaterials',
  folder: 'paletteGroupFolders',
  task: 'paletteGroupTasks',
  account: 'paletteGroupAccounts',
  query: 'paletteGroupRecentSearches'
};

function rowKindOf(category: MaterialCategory): TeamMaterialRowKind {
  return category;
}

/** "Video · 3.2 MB", "In progress": what a row is, said on its right. */
function hintOf(
  item: PaletteResult,
  t: ReturnType<typeof useI18n>['t'],
  language: string
): string | null {
  const facts = item.facts;
  if (!facts) return null;
  if (facts.status) return taskStatusLabel(facts.status, t);
  if (facts.catalog) return [facts.path, t('productCatalogSection')].filter(Boolean).join(' · ');
  return (
    [
      facts.path ?? null,
      facts.category ? t(CATEGORY_LABEL[facts.category]) : null,
      // A Google document has no size worth saying ("1 B"), so none is said.
      facts.sizeBytes && facts.category !== 'other' ? formatSize(facts.sizeBytes, language) : null
    ]
      .filter(Boolean)
      .join(' · ') || null
  );
}

const ORDER: readonly PaletteKind[] = ['material', 'folder', 'task', 'account'];

export function WorkspacePalette({
  query,
  onQueryChange,
  results,
  loading,
  onClose,
  footer
}: {
  query: string;
  onQueryChange: (value: string) => void;
  results: readonly PaletteResult[];
  loading: boolean;
  onClose: () => void;
  /** A line under the list — the shortcut sheet's way in, usually. */
  footer?: ReactNode;
}) {
  const { t, language } = useI18n();
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const groups = useMemo(() => {
    // Recent items keep the order they were opened in, under one heading of their own —
    // the searches used lately above them (search rework, 2026-10).
    const searches = results.filter(result => result.kind === 'query');
    const recent = results.filter(result => result.recent && result.kind !== 'query');
    if (searches.length > 0 || recent.length > 0) {
      return [
        ...(searches.length > 0
          ? [{ kind: 'query' as PaletteKind | 'recent', items: searches }]
          : []),
        ...(recent.length > 0 ? [{ kind: 'recent' as PaletteKind | 'recent', items: recent }] : [])
      ];
    }
    return ORDER.map(kind => ({
      kind: kind as PaletteKind | 'recent',
      items: results.filter(result => result.kind === kind)
    })).filter(group => group.items.length > 0);
  }, [results]);
  const input = useRef<HTMLInputElement>(null);
  // The field has the caret the moment the palette opens (024): the dialog's own first focus
  // could land on it a frame late, and the first letters typed went nowhere.
  useEffect(() => {
    let frame = 0;
    let tries = 0;
    const focus = () => {
      const node = input.current;
      if (!node) return;
      node.focus();
      if (document.activeElement !== node && tries < 10) {
        tries += 1;
        frame = requestAnimationFrame(focus);
      }
    };
    focus();
    return () => cancelAnimationFrame(frame);
  }, []);
  /* The list as one sequence, because that is how the arrows move through it. */
  const flat = useMemo(() => groups.flatMap(group => group.items), [groups]);

  // A new answer starts at the top: the row that was chosen is about a query
  // that is no longer the one in the field.
  useEffect(() => setActive(0), [results]);

  useEffect(() => {
    const node = listRef.current?.querySelector<HTMLElement>('[data-active="true"]');
    // Guarded: jsdom has no scrolling, and a palette that throws while you
    // hold Down is worse than one that does not scroll.
    if (typeof node?.scrollIntoView === 'function') node.scrollIntoView({ block: 'nearest' });
  }, [active]);

  /**
   * Closing first, then going.
   *
   * Both are writes to the address — the palette lives in it, and every result
   * is a link — so the order is the whole of whether it works. Running first
   * put the destination in the history and then the close put the address the
   * palette was opened from straight back on top of it, so Enter appeared to
   * do nothing at all.
   */
  const choose = (item: PaletteResult | undefined) => {
    if (!item) return;
    if (item.fill !== undefined) {
      // A remembered search is not a destination: its words go back in the field.
      onQueryChange(item.fill);
      input.current?.focus();
      return;
    }
    onClose();
    item.run();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (flat.length === 0) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive(current => (current + step + flat.length) % flat.length);
      return;
    }
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      setActive(event.key === 'Home' ? 0 : flat.length - 1);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      choose(flat[active]);
    }
  };

  return (
    <Modal
      layout="search"
      labelledBy="workspace-palette-title"
      onClose={onClose}
      closeLabel={t('teamCancel')}
      size="md"
      initialFocus="#workspace-palette-input"
    >
      <div className="workspace-palette" onKeyDown={onKeyDown}>
        <h2 id="workspace-palette-title" className="visually-hidden">
          {t('paletteTitle')}
        </h2>
        {/* The inventory's field (070, T081), at the palette's size; it stays the combobox
            whose arrows walk the list below while the focus never leaves it. */}
        <Input
          ref={input}
          size="lg"
          className="workspace-palette-field"
          leading={<Search size={ICON_SIZE} strokeWidth={ICON_STROKE} />}
          trailing={
            /* Beside the field, not in place of the list: the answers that are
               already there stay readable while the next ones are on the way. */
            loading ? <Spinner size="sm" label={t('loading')} /> : undefined
          }
          id="workspace-palette-input"
          autoFocus
          type="search"
          value={query}
          role="combobox"
          aria-expanded
          aria-controls="workspace-palette-list"
          aria-activedescendant={flat[active] ? `palette-${flat[active]!.id}` : undefined}
          aria-label={t('paletteTitle')}
          placeholder={t('palettePlaceholder')}
          onChange={event => onQueryChange(event.target.value)}
        />
        <div
          id="workspace-palette-list"
          className="workspace-palette-list modal-search-results"
          role="listbox"
          ref={listRef}
        >
          {groups.length === 0 && !loading && (
            <EmptyState
              size="sm"
              title={query.trim() === '' ? t('paletteStart') : t('paletteNothing')}
            />
          )}
          {groups.map(group => (
            <div key={group.kind} className="workspace-palette-group" role="group">
              <p className="workspace-palette-heading">
                {t(group.kind === 'recent' ? 'paletteGroupRecent' : KIND_HEADING[group.kind])}
              </p>
              {group.items.map(item => {
                const index = flat.indexOf(item);
                const Icon = KIND_ICON[item.kind];
                /* An option, not a button (070, T081): the focus stays in the field, which walks
                   the list by `aria-activedescendant`; a press here chooses, as Enter does. */
                return (
                  <div
                    key={item.id}
                    id={`palette-${item.id}`}
                    role="option"
                    tabIndex={-1}
                    aria-selected={index === active}
                    data-active={index === active}
                    className="workspace-palette-option"
                    onMouseEnter={() => setActive(index)}
                    onClick={() => choose(item)}
                  >
                    {item.facts?.catalog ? (
                      <ClipboardList
                        size={ICON_SIZE}
                        strokeWidth={ICON_STROKE}
                        aria-hidden="true"
                      />
                    ) : item.kind === 'material' && item.facts?.category ? (
                      <KindIcon kind={rowKindOf(item.facts.category)} />
                    ) : (
                      <Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                    )}
                    <span className="workspace-palette-name">{item.name}</span>
                    {item.tagged && <MaterialTagChips {...item.tagged} />}
                    {(item.hint ?? hintOf(item, t, language)) && (
                      <small>{item.hint ?? hintOf(item, t, language)}</small>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
        {footer}
      </div>
    </Modal>
  );
}
