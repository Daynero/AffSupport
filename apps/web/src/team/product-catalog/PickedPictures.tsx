import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Image, X } from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { IconButton } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { leaveCopy } from '../../lib/auto-crossfade';
import { BeforeChange } from '../../lib/before-change';
import { moveFromPlaces, rememberPlaces } from '../../lib/layout-move';
import { morphPage } from '../../tools/page-drop-motion';
import type { QueuedCatalogImage } from './useCatalogImageImport';

const LIST = '.catalog-image-picked:not(.is-leaving)';
const TILE = `${LIST} > li:not(.is-leaving)`;

/**
 * The pictures chosen and not sent yet, as pictures.
 *
 * They arrive where they belong, one taken out fades where it stood and the rest close the gap;
 * with the first one the wide zone above closes into its line «Add more», and opens again with
 * the last one gone (`morphPage`, as on a free tool's page).
 */
export function PickedPictures({
  files,
  shown,
  busy,
  page,
  onRemove
}: {
  files: readonly QueuedCatalogImage[];
  /** How many are drawn; the rest wait for «Show more». */
  shown: number;
  busy: boolean;
  /** What holds the zone and this list. */
  page: RefObject<HTMLElement | null>;
  onRemove: (key: string) => void;
}) {
  const { t } = useI18n();
  const drawn = files.slice(0, shown);
  const of = drawn.map(item => item.key).join('|');
  const before = useRef(files.length);
  const turns = !files.length !== !before.current;
  useLayoutEffect(() => {
    before.current = files.length;
    if (!page.current) return;
    if (turns) morphPage(page.current);
    moveFromPlaces(page.current);
  });
  const letGo = () => {
    const root = page.current;
    if (!root) return;
    rememberPlaces(root, TILE);
    if (turns) {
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
  return (
    <>
      <BeforeChange of={of} run={letGo} />
      {drawn.length > 0 && (
        <ul
          className="catalog-image-picked"
          data-file-list
          data-crossfade="off"
          aria-label={t('catalogImagesQueued', { count: files.length })}
        >
          {drawn.map(item => (
            <li key={item.key} data-picked={item.key}>
              <Thumbnail file={item.file} />
              <span className="catalog-image-picked-name" title={item.file.name}>
                {item.file.name}
              </span>
              <IconButton
                size="sm"
                variant="ghost"
                title=""
                label={t('productCatalogImagesRemove', { name: item.file.name })}
                disabled={busy}
                onClick={() => onRemove(item.key)}
              >
                <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
              </IconButton>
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
