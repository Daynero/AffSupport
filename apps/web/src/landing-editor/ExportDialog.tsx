import { useMemo, useState } from 'react';
import { FolderOpen } from 'lucide-react';
import {
  landingTranslateAsks,
  type LandingBlock,
  type LandingEditState,
  type LandingExportItem,
  type LandingExportRequest,
  type LandingMedia
} from '@video-compressor/shared';
import { ICON_SIZE, ICON_STROKE } from '../components/icons';
import {
  Button,
  Checkbox,
  IconButton,
  Modal,
  Progress,
  SegmentedControl
} from '../components/ui/index';
import { formatSize } from '../format';
import { useWords } from './language';
import { failureKey } from './messages';
import type { ExportHandle } from './useExport';

type Quality = LandingExportRequest['images'];

export function ExportDialog({
  open,
  onClose,
  name,
  languages,
  blocks,
  media,
  exporting,
  state,
  onReveal
}: {
  open: boolean;
  onClose: () => void;
  name: string;
  languages: readonly string[];
  blocks: readonly LandingBlock[];
  media: readonly LandingMedia[];
  exporting: ExportHandle;
  /** The landing as it is now. */
  state: LandingEditState;
  onReveal: (language: string) => void;
}) {
  const { t, locale, languageName } = useWords();
  /** Left out by hand; a language translated later is in by itself. */
  const [without, setWithout] = useState<ReadonlySet<string>>(new Set());
  const [images, setImages] = useState<Quality>('optimal');
  const [videos, setVideos] = useState<Quality>('optimal');
  const [archive, setArchive] = useState(true);
  const [stripMetadata, setStrip] = useState(true);
  const [renameMedia, setRename] = useState(false);
  const { view, running, starting, measuring, progress } = exporting;
  const chosen = languages.filter(code => !without.has(code));
  /** Texts that would leave in the language of the original. */
  const untranslated = useMemo(() => {
    const counts = new Map<string, number>();
    if (open)
      for (const code of languages) {
        const asks = landingTranslateAsks(state, blocks, code);
        counts.set(
          code,
          asks.reduce((sum, ask) => sum + ask.blocks.length, 0)
        );
      }
    return counts;
  }, [open, languages, state, blocks]);
  const busy = running || starting;
  const base = name.replace(/\.zip$/iu, '');
  const made = view?.items.filter(item => item.status === 'done') ?? [];
  const finished = Boolean(view && !running && made.length);
  // Not all of it is there, or the landing has changed since.
  const again =
    chosen.some(code => !made.some(item => item.language === code)) ||
    (exporting.made !== null && exporting.made !== state);

  const quality = (label: string, value: Quality, set: (value: Quality) => void) => (
    <div className="landing-editor-line">
      <span>{label}</span>
      <SegmentedControl
        size="sm"
        label={label}
        value={value}
        disabled={busy}
        onChange={next => {
          set(next);
          exporting.clear();
        }}
        options={[
          { value: 'optimal', label: t('optimal') },
          { value: 'high', label: t('landingEditorHigh') },
          { value: 'original', label: t('landingEditorUntouched') }
        ]}
      />
    </div>
  );
  const tick = (label: string, checked: boolean, set: (checked: boolean) => void) => (
    <Checkbox
      label={label}
      checked={checked}
      disabled={busy}
      onChange={next => {
        set(next);
        exporting.clear();
      }}
    />
  );
  const outcome = (item: LandingExportItem | undefined) => {
    if (!item) return null;
    if (item.status === 'running') return `${Math.round(item.progress)} %`;
    if (item.status === 'failed')
      return t(failureKey(item.error ?? '', 'landingEditorExportFailed'));
    if (item.status === 'canceled') return t('landingEditorCanceled');
    if (item.status !== 'done' || item.outputBytes === null) return null;
    return item.originalBytes === null
      ? formatSize(item.outputBytes, locale)
      : `${formatSize(item.originalBytes, locale)} → ${formatSize(item.outputBytes, locale)}`;
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('landingEditorExportTitle')}
      size="md"
      footer={
        running || measuring ? (
          <Button variant="outline" color="neutral" onClick={() => void exporting.cancel()}>
            {t('cancel')}
          </Button>
        ) : (
          <>
            {finished && (
              <Button
                variant={again ? 'outline' : 'solid'}
                color={again ? 'neutral' : 'primary'}
                leading={
                  <FolderOpen size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                }
                onClick={() => onReveal(made[0]!.language)}
              >
                {t('landingEditorReveal')}
              </Button>
            )}
            {(!finished || again) && (
              <Button
                loading={starting}
                disabled={!chosen.length}
                onClick={() =>
                  void exporting.start({
                    languages: chosen,
                    images,
                    videos,
                    archive,
                    stripMetadata,
                    renameMedia
                  })
                }
              >
                {`${t('landingEditorExport')} ${chosen.length}`}
              </Button>
            )}
          </>
        )
      }
    >
      <div className="landing-editor-export">
        <ul className="landing-editor-files">
          {languages.map(code => {
            const item = view?.items.find(one => one.language === code);
            return (
              <li key={code} className="landing-editor-line">
                <Checkbox
                  label={
                    <span className="landing-editor-caption">
                      <strong>
                        {item?.output ??
                          `${base}${languages.length > 1 ? `-${code}` : ''}${archive ? '.zip' : ''}`}
                      </strong>
                      <small>
                        {languageName(code)}
                        {Boolean(untranslated.get(code)) &&
                          ` · ${t('landingEditorNotTranslated', { count: untranslated.get(code)! })}`}
                      </small>
                    </span>
                  }
                  checked={!without.has(code)}
                  disabled={busy}
                  onChange={checked => {
                    exporting.clear();
                    setWithout(before => {
                      const next = new Set(before);
                      if (checked) next.delete(code);
                      else next.add(code);
                      return next;
                    });
                  }}
                />
                <span className="landing-editor-count" data-failed={item?.status === 'failed'}>
                  {outcome(item)}
                </span>
                {item?.status === 'done' && made.length > 1 && !running && (
                  <IconButton
                    size="sm"
                    label={t('landingEditorReveal')}
                    onClick={() => onReveal(code)}
                  >
                    <FolderOpen size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                  </IconButton>
                )}
              </li>
            );
          })}
        </ul>
        {media.some(item => item.kind === 'image' || item.kind === 'background') &&
          quality(t('landingEditorPictures'), images, setImages)}
        {media.some(item => item.kind === 'video' || item.kind === 'embed') &&
          quality(t('landingEditorVideos'), videos, setVideos)}
        {tick(t('landingEditorArchive'), archive, setArchive)}
        {tick(t('landingEditorStrip'), stripMetadata, setStrip)}
        {tick(t('landingEditorRename'), renameMedia, setRename)}
        {measuring && <Progress label={t('landingEditorMeasuring')} />}
        {progress !== null && <Progress value={progress} label={t('landingEditorExportTitle')} />}
      </div>
    </Modal>
  );
}
