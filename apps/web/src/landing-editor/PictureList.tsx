import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Download, ImageIcon, Replace } from 'lucide-react';
import type {
  LandingMedia,
  LandingPictureReason,
  LandingPictureToReplace
} from '@video-compressor/shared';
import { ICON_SIZE, ICON_STROKE } from '../components/icons';
import { Button, FileTrigger } from '../components/ui/index';
import { still } from '../lib/layout-move';
import { slideTiming } from '../tools/pane-motion';
import { readPicture } from './api';
import { useWords } from './language';
import { acceptedTypes } from './media';

const ICON = { size: ICON_SIZE, strokeWidth: ICON_STROKE, 'aria-hidden': true } as const;

const WAS = {
  person: 'landingEditorWasPerson',
  product: 'landingEditorWasProduct',
  price: 'landingEditorWasPrice',
  oldPrice: 'landingEditorWasOldPrice'
} as const;

/** The landing's own pictures, one after another; those already read stay as the list changes. */
function usePictures(project: string, list: readonly LandingPictureToReplace[]) {
  const [urls, setUrls] = useState<Readonly<Record<string, string>>>({});
  const made = useMemo(() => new Map<string, string>(), []);
  const ids = list.map(({ media }) => media.id).join('\n');
  useEffect(() => {
    let live = true;
    void (async () => {
      for (const id of ids.split('\n')) {
        if (!id || made.has(id)) continue;
        // Without its picture the row still says what is wrong and where.
        const blob = await readPicture(project, id).catch(() => null);
        if (!live) return;
        if (!blob) continue;
        const url = URL.createObjectURL(blob);
        made.set(id, url);
        setUrls(before => ({ ...before, [id]: url }));
      }
    })();
    return () => {
      live = false;
    };
  }, [project, ids, made]);
  useEffect(
    () => () => {
      for (const url of made.values()) URL.revokeObjectURL(url);
      made.clear();
    },
    [made]
  );
  return urls;
}

/** A picture replaced leaves the list: what stands below it slides up, not jumps. */
function useSmoothHeight(rows: string) {
  const box = useRef<HTMLUListElement>(null);
  const was = useRef<number | null>(null);
  useLayoutEffect(() => {
    const node = box.current;
    const from = was.current;
    if (!node) return;
    const to = node.offsetHeight;
    was.current = to;
    if (from === null || from === to || still()) return;
    node.animate(
      [
        { height: `${from}px`, overflow: 'clip' },
        { height: `${to}px`, overflow: 'clip' }
      ],
      slideTiming()
    );
  }, [rows]);
  return box;
}

/** The pictures that still say what the text no longer says, and what to do about each. */
export function PictureList({
  project,
  list,
  busy,
  onPlace,
  onDownload,
  onReplace
}: {
  project: string;
  list: readonly LandingPictureToReplace[];
  /** Pictures whose new file is on its way. */
  busy: ReadonlySet<string>;
  onPlace: (id: string, page: string) => void;
  onDownload: (media: LandingMedia) => void;
  onReplace: (media: LandingMedia, file: File) => void;
}) {
  const { t, languageName } = useWords();
  const urls = usePictures(project, list);
  const box = useSmoothHeight(list.map(({ media }) => media.id).join('\n'));
  const told = ({ why, was }: LandingPictureReason) =>
    why === 'language'
      ? t('landingEditorWasLanguage', { was: languageName(was) })
      : t(WAS[why], { was });
  return (
    <ul ref={box} className="landing-editor-pictures">
      {list.map(({ media, words, reasons }) => (
        <li key={media.id}>
          <Button
            variant="ghost"
            color="neutral"
            className="landing-editor-picture"
            aria-label={`${t('landingEditorShowPlaces')}: ${words}`}
            onClick={() => onPlace(media.id, media.page)}
          >
            <span className="landing-editor-thumbnail">
              {urls[media.id] ? <img src={urls[media.id]} alt="" /> : <ImageIcon {...ICON} />}
            </span>
          </Button>
          <div className="landing-editor-drawn">
            {reasons.map(reason => (
              <strong key={reason.why}>{told(reason)}</strong>
            ))}
            <q title={words}>{words}</q>
          </div>
          <div className="landing-editor-row">
            <Button
              size="sm"
              variant="ghost"
              color="neutral"
              leading={<Download {...ICON} />}
              onClick={() => onDownload(media)}
            >
              {t('landingEditorDownload')}
            </Button>
            <FileTrigger
              allowsMultiple={false}
              acceptedFileTypes={acceptedTypes(media)}
              onSelect={([file]) => file && onReplace(media, file)}
            >
              <Button
                size="sm"
                variant="soft"
                loading={busy.has(media.id)}
                leading={<Replace {...ICON} />}
              >
                {t('landingEditorReplace')}
              </Button>
            </FileTrigger>
          </div>
        </li>
      ))}
    </ul>
  );
}
