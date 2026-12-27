import { memo, useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import type { TeamMaterialRowKind } from '@video-compressor/shared';
import { IconButton, Toolbar } from '../../components/ui/index';
import { FileName } from '../../components/ui/FileName';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { displayedSize } from '../../format';
import { useI18n } from '../../i18n';
import { BeforeChange } from '../../lib/before-change';
import { moveFromPlaces, rememberPlaces } from '../../lib/layout-move';
import { kindLabelKey } from './rowKinds';

/** How many lines are drawn at first, and how many more each time the end comes near. */
const PORTION = 60;

export interface ChosenItem {
  id: string;
  name: string;
  kind: TeamMaterialRowKind;
  companionKind?: string | null;
  sizeBytes: number | null;
  mimeType: string | null;
}

/**
 * What is chosen, one line each: the picture, the name, the size, and the way out of the choice.
 * Hundreds may be chosen, so the lines are drawn as they are scrolled to.
 */
export function PaneChosen<T extends ChosenItem>({
  items,
  picture,
  onRemove
}: {
  items: readonly T[];
  /** The same function while nothing about the pictures changed: the lines are not drawn again. */
  picture: (item: T) => ReactNode;
  onRemove: (item: T) => void;
}) {
  const { t } = useI18n();
  const list = useRef<HTMLUListElement>(null);
  const [drawn, setDrawn] = useState(PORTION);
  const latest = useRef(onRemove);
  latest.current = onRemove;
  const remove = useCallback((item: ChosenItem) => latest.current(item as T), []);

  // The lines under the one that went close up on it.
  const remember = useCallback(() => rememberPlaces(list.current, 'li'), []);
  useLayoutEffect(() => {
    moveFromPlaces(list.current);
  }, [items.length]);

  const watcher = useCallback((node: HTMLLIElement | null) => {
    if (!node) return;
    if (typeof IntersectionObserver === 'undefined') {
      setDrawn(Number.POSITIVE_INFINITY);
      return;
    }
    const observer = new IntersectionObserver(
      entries => {
        if (entries.some(entry => entry.isIntersecting)) setDrawn(count => count + PORTION);
      },
      { root: node.closest('.ui-side-panel-body'), rootMargin: '400px 0px' }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  return (
    <>
      <BeforeChange of={items.length} run={remember} />
      {/* One stop for Tab however many are chosen: the arrows go from cross to cross. */}
      <Toolbar
        orientation="vertical"
        label={t('teamExplorerDeselect')}
        className="team-explorer-pane-chosen-bar"
      >
        <ul
          ref={list}
          className="team-explorer-pane-chosen"
          aria-label={t('teamExplorerChosenList')}
        >
          {items.slice(0, drawn).map(item => (
            <ChosenLine
              key={item.id}
              item={item}
              picture={picture as (item: ChosenItem) => ReactNode}
              onRemove={remove}
            />
          ))}
          {/* Keyed by how far it has got: the next portion is asked for by a new end. */}
          {items.length > drawn && <li key={`more:${drawn}`} ref={watcher} aria-hidden="true" />}
        </ul>
      </Toolbar>
    </>
  );
}

const ChosenLine = memo(function ChosenLine({
  item,
  picture,
  onRemove
}: {
  item: ChosenItem;
  picture: (item: ChosenItem) => ReactNode;
  onRemove: (item: ChosenItem) => void;
}) {
  const { t, language } = useI18n();
  return (
    <li className="team-explorer-pane-chosen-line">
      {picture(item)}
      <span className="team-explorer-pane-chosen-name" title={item.name}>
        <FileName name={item.name} />
      </span>
      <span className="team-explorer-pane-chosen-size">
        {(item.kind === 'folder' ? null : displayedSize(item.sizeBytes, item.mimeType, language)) ??
          t(kindLabelKey(item))}
      </span>
      <IconButton
        size="sm"
        variant="ghost"
        label={t('teamExplorerDeselectNamed', { name: item.name })}
        title={t('teamExplorerDeselect')}
        onClick={event => {
          // The hand stays in the list: the next line's cross takes the focus.
          const line = event.currentTarget.closest('li');
          const next = line?.nextElementSibling?.querySelector('button');
          (next ?? line?.previousElementSibling?.querySelector('button'))?.focus({
            preventScroll: true
          });
          onRemove(item);
        }}
      >
        <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
      </IconButton>
    </li>
  );
});
