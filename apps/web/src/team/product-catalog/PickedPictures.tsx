import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Check, Image, TriangleAlert, X } from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { IconButton, Progress } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { leaveCopy } from '../../lib/auto-crossfade';
import { BeforeChange } from '../../lib/before-change';
import { moveFromPlaces, rememberPlaces } from '../../lib/layout-move';
import { morphPage } from '../../tools/page-drop-motion';

const LIST = '.catalog-image-picked:not(.is-leaving)';
const TILE = `${LIST} > li:not(.is-leaving)`;

export interface PictureTile {
  key: string;
  file: File;
  /** How it is doing once sent; left out while it is only chosen. */
  mark?: 'waiting' | 'sending' | 'checking' | 'ready' | 'failed';
  /** How much of it is there, 0…100. */
  sent?: number;
  /** The same in words, for a reader. */
  says?: string;
}

/**
 * The pictures of one upload, as pictures: chosen, then on their way, then there.
 *
 * They arrive where they belong, one taken out fades where it stood and the rest close the gap;
 * with the first one the wide zone above closes into its line «Add more», and opens again with
 * the last one gone (`morphPage`, as on a free tool's page). Sent, the same tiles stay: only
 * what is above them changes, and each shows its own progress.
 */
export function PickedPictures({
  tiles,
  shown,
  label,
  scene,
  busy,
  page,
  onRemove
}: {
  tiles: readonly PictureTile[];
  /** How many are drawn; the rest wait for «Show more». */
  shown: number;
  label: string;
  /** What stands above the tiles: a change of it moves them. */
  scene: string;
  busy: boolean;
  /** What holds the zone and this list. */
  page: RefObject<HTMLElement | null>;
  /** Left out once they are sent. */
  onRemove?: (key: string) => void;
}) {
  const { t } = useI18n();
  const drawn = tiles.slice(0, shown);
  const of = `${scene}:${drawn.map(item => item.key).join('|')}`;
  const before = useRef({ count: tiles.length, scene });
  const moved = before.current.scene !== scene;
  const turns = !moved && !tiles.length !== !before.current.count;
  useLayoutEffect(() => {
    before.current = { count: tiles.length, scene };
    if (!page.current) return;
    if (turns) morphPage(page.current);
    moveFromPlaces(page.current);
  });
  const letGo = () => {
    const root = page.current;
    if (!root) return;
    rememberPlaces(root, TILE);
    if (turns || moved) {
      root.querySelectorAll('.add-files-section.is-leaving').forEach(copy => copy.remove());
      leaveCopy(root.querySelector<HTMLElement>('.add-files-section'), 'is-leaving');
    }
    // The last one takes the list with it.
    if (!drawn.length) return leaveCopy(root.querySelector<HTMLElement>(LIST), 'is-leaving');
    const stay = new Set(drawn.map(item => item.key));
    root.querySelectorAll<HTMLElement>(TILE).forEach(tile => {
      if (!stay.has(tile.dataset.picked ?? '')) leaveCopy(tile, 'is-leaving');
    });
  };
  /** The pressed button leaves with its picture: the focus goes on to the one beside it. */
  const remove = (key: string) => {
    const at = drawn.findIndex(item => item.key === key);
    const beside = (drawn[at + 1] ?? drawn[at - 1])?.key;
    const next =
      beside &&
      Array.from(page.current?.querySelectorAll<HTMLElement>(TILE) ?? [])
        .find(tile => tile.dataset.picked === beside)
        ?.querySelector<HTMLElement>('button');
    (next || page.current)?.focus({ preventScroll: true });
    onRemove?.(key);
  };
  return (
    <>
      <BeforeChange of={of} run={letGo} />
      {drawn.length > 0 && (
        <ul className="catalog-image-picked" data-file-list data-crossfade="off" aria-label={label}>
          {drawn.map(({ key, file, mark, sent, says }) => (
            <li key={key} data-picked={key} data-mark={mark}>
              <Thumbnail file={file} />
              {(mark === 'sending' || mark === 'checking') && (
                <Progress
                  decorative
                  size="sm"
                  className="catalog-image-picked-progress"
                  value={mark === 'sending' ? sent : undefined}
                />
              )}
              {(mark === 'ready' || mark === 'failed') && (
                <span className="catalog-image-picked-mark" aria-hidden="true">
                  {mark === 'ready' ? (
                    <Check size={ICON_SIZE} strokeWidth={ICON_STROKE} />
                  ) : (
                    <TriangleAlert size={ICON_SIZE} strokeWidth={ICON_STROKE} />
                  )}
                </span>
              )}
              <span className="catalog-image-picked-name" title={file.name}>
                {file.name}
              </span>
              {says && <span className="sr-only">{says}</span>}
              {onRemove && (
                <IconButton
                  size="sm"
                  variant="ghost"
                  title=""
                  label={t('productCatalogImagesRemove', { name: file.name })}
                  disabled={busy}
                  onClick={() => remove(key)}
                >
                  <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                </IconButton>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** The file itself, drawn from the disk: nothing is sent for it. */
function Thumbnail({ file }: { file: File }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (typeof URL.createObjectURL !== 'function') return;
    const made = URL.createObjectURL(file);
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [file]);
  return (
    <span className="catalog-image-picked-preview">
      {url ? (
        <img src={url} alt="" decoding="async" onError={() => setUrl(null)} />
      ) : (
        <Image size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
      )}
    </span>
  );
}
