import { useEffect, useState } from 'react';
import { ChevronLeft, FileText, RotateCcw, Undo2 } from 'lucide-react';
import {
  pageTrail,
  type LandingEditState,
  type LandingPage,
  type LandingSite
} from '@video-compressor/shared';
import { ICON_SIZE, ICON_STROKE } from '../components/icons';
import { Badge, Breadcrumb, Button, IconButton } from '../components/ui/index';
import { useI18n } from '../i18n';
import { readThumbnail } from './api';

const ICON = { size: ICON_SIZE, strokeWidth: ICON_STROKE, 'aria-hidden': true } as const;

const folderOf = (path: string) => path.split('/').slice(0, -1).join('/');

/** Small pictures of the pages, asked for one by one: the local app draws one at a time too. */
function useThumbnails(project: string, pages: readonly LandingPage[]) {
  const [urls, setUrls] = useState<Readonly<Record<string, string>>>({});
  // A page renamed by an edit is the same picture to ask for.
  const paths = pages.map(({ path }) => path).join('\n');
  useEffect(() => {
    let live = true;
    const made: string[] = [];
    void (async () => {
      for (const path of paths.split('\n')) {
        const blob = await readThumbnail(project, path);
        if (!live) return;
        if (!blob) continue;
        const url = URL.createObjectURL(blob);
        made.push(url);
        setUrls(before => ({ ...before, [path]: url }));
      }
    })();
    return () => {
      live = false;
      for (const url of made) URL.revokeObjectURL(url);
    };
  }, [project, paths]);
  return urls;
}

/** Every page of the landing, and which of them were changed (097). */
export function PagesPanel({
  project,
  pages,
  page,
  changed,
  onOpen,
  onReset,
  undoable,
  onUndo
}: {
  project: string;
  pages: readonly LandingPage[];
  page: string;
  changed: ReadonlySet<string>;
  onOpen: (page: string) => void;
  onReset: (page: string) => void;
  /** The page just reset, while nothing else has been done since. */
  undoable: string | null;
  onUndo: () => void;
}) {
  const { t } = useI18n();
  const thumbnails = useThumbnails(project, pages);
  return (
    <nav className="landing-editor-pages" aria-label={t('landingEditorPages')}>
      <ul>
        {pages.map(({ path, title }) => (
          <li key={path} data-current={path === page || undefined}>
            <Button
              block
              variant="ghost"
              color="neutral"
              aria-current={path === page ? 'page' : undefined}
              onClick={() => onOpen(path)}
            >
              <span className="landing-editor-page">
                <span className="landing-editor-thumbnail">
                  {thumbnails[path] ? (
                    <img src={thumbnails[path]} alt="" />
                  ) : (
                    <FileText {...ICON} />
                  )}
                </span>
                <span className="landing-editor-caption">
                  <strong title={title}>{title}</strong>
                  <small title={path}>{folderOf(path) || path}</small>
                </span>
              </span>
            </Button>
            {path === undoable && !changed.has(path) && (
              <span className="landing-editor-changed">
                <Button
                  size="sm"
                  variant="ghost"
                  color="neutral"
                  leading={<Undo2 {...ICON} />}
                  onClick={onUndo}
                >
                  {t('landingEditorUndo')}
                </Button>
              </span>
            )}
            {changed.has(path) && (
              <span className="landing-editor-changed">
                <Badge size="sm" color="primary">
                  {t('landingEditorChanged')}
                </Badge>
                <IconButton
                  size="sm"
                  label={`${t('landingEditorResetPage')}: ${title}`}
                  title={t('landingEditorResetPage')}
                  onClick={() => onReset(path)}
                >
                  <RotateCcw {...ICON} />
                </IconButton>
              </span>
            )}
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** The way back, and the way here from the first page. */
export function PagePath({
  site,
  state,
  page,
  onOpen,
  onBack
}: {
  site: LandingSite;
  state: LandingEditState;
  page: string;
  onOpen: (page: string) => void;
  onBack: (() => void) | null;
}) {
  const { t } = useI18n();
  const titles = new Map(site.pages.map(({ path, title }) => [path, title]));
  return (
    <div className="landing-editor-path">
      <IconButton
        size="sm"
        label={t('landingEditorBack')}
        disabled={!onBack}
        onClick={() => onBack?.()}
      >
        <ChevronLeft {...ICON} />
      </IconButton>
      <Breadcrumb
        label={t('landingEditorPath')}
        items={pageTrail(site, page, state).map(path => ({
          id: path,
          label: titles.get(path) ?? path,
          onSelect: () => onOpen(path)
        }))}
      />
    </div>
  );
}
