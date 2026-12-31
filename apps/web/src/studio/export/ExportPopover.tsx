/**
 * The export button and what opens from it (087): where the finished video goes, the one being
 * made, the ones waiting, and the ones made. One place for all of it, for every tool.
 *
 * The form stays open while a video is being made: another can be put in the queue, and the
 * editor under it is never blocked.
 */

import { ChevronDown, FileVideo, Folder, Replace, RotateCw, X } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import {
  Button,
  Checkbox,
  FileName,
  IconButton,
  Link,
  Popover,
  Progress,
  SegmentedControl
} from '../../components/ui/index';
import { formatMoment } from '../../format';
import { useI18n } from '../../i18n';
import { internalLink } from '../../lib/navigation';
import { StitchField } from '../stitch/StitchField';
import type { StitchReady } from '../stitch/StitchPlan';
import { useTile } from '../media/hooks';
import type { MediaLibrary } from '../montage/types';
import { nameOfFolder } from './thisComputer';
import type { ExportModel, ExportResult, ExportRun } from './types';
import { useExportNotice } from './useExportNotice';

/** The finished videos shown before «show more». */
const RESULTS_SHOWN = 5;

export interface ExportPopoverProps {
  teamId: string;
  model: ExportModel;
  variations: number;
  /** The variation on screen: the one that is exported unless others are ticked. */
  current: number;
  library: MediaLibrary;
  disabled: boolean;
  /** It was asked for and waits until a video from this computer is in the space. */
  held?: { percent: number; cancel(): void } | null;
  /** Making the montage comes first yet, so another button is the one to press. */
  quiet?: boolean;
  /** Stands in place of the button while a video cannot be made here; null when it can. */
  agent?: ReactNode;
  /** The same, while videos are stitched on this computer: null when the app here can do it. */
  stitchAgent?: ReactNode;
  onPickFolder(): void;
  /** The montage is on screen; a window left open behind it does not count as looking. */
  shown?: boolean;
  /** The file whose picture stands for a video the space does not have: the montage's source. */
  cover?: string | null;
}

export function ExportPopover({
  teamId,
  model,
  variations,
  current,
  library,
  disabled,
  held = null,
  quiet = false,
  agent = null,
  stitchAgent = null,
  onPickFolder,
  shown = true,
  cover = null
}: ExportPopoverProps) {
  const { t, language } = useI18n();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<readonly number[] | null>(null);
  const [all, setAll] = useState(false);
  const { running, waiting, results, stitching } = model;
  const [stitchReady, setStitchReady] = useState<StitchReady>('reading');
  const [settings, setSettings] = useState(false);
  useExportNotice(model, open && shown);
  // Left while it was open: the window has nothing to stand by on the home, and is not there on return.
  if (open && !shown) {
    setOpen(false);
    setSettings(false);
  }

  const onSpace = model.target === 'space';
  // Stitching is asked for and switched off in the space: its settings come before the export.
  const settle = stitching.on && stitchReady === 'off';
  const aside = stitching.on && settings;
  const selected = (chosen ?? [current]).filter(at => at < variations);
  const percent = running ? Math.round(running.percent ?? 0) : 0;
  const longest = t('montageExporting', { percent: 100 });

  const toggle = (at: number, on: boolean) =>
    setChosen(
      [...new Set(on ? [...selected, at] : selected.filter(value => value !== at))].sort(
        (a, b) => a - b
      )
    );

  return (
    <>
      <Button
        ref={trigger}
        color={quiet ? 'neutral' : 'primary'}
        variant={quiet ? 'soft' : 'solid'}
        size="md"
        // What is being made is stopped from here, whatever became of the montage since.
        disabled={disabled && !running && waiting.length === 0}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(value => !value)}
      >
        {/* The longest text sets the width, so the button does not move as the number grows. */}
        <span className="montage-stable">
          <span className="montage-stable-ghost" aria-hidden="true">
            {longest}
          </span>
          <span className="montage-stable-text">
            {running ? t('montageExporting', { percent }) : t('insertsExport')}
          </span>
        </span>
      </Button>
      <Popover
        open={open}
        // A press beside the stitching settings closes them alone: this window waits for them.
        onClose={() => {
          if (!aside) setOpen(false);
        }}
        anchor={trigger}
        placement="bottom-end"
        label={t('insertsExport')}
        // The settings open from here, over the montage, and this window lies above every dialog: it
        // steps aside for them, still open, and is where it was when they close.
        className={aside ? 'montage-export is-aside' : 'montage-export'}
      >
        <div className="montage-export-form">
          <SegmentedControl
            size="sm"
            label={t('insertsExport')}
            value={model.target}
            onChange={model.setTarget}
            options={[
              { value: 'space', label: t('studioSpace') },
              { value: 'local', label: t('studioLocal') }
            ]}
          />
          <ul className="montage-rows">
            {variations > 1 && (
              <li className="montage-row">
                <span className="montage-row-label">{t('insertsVariations')}</span>
                <div className="montage-checks">
                  {Array.from({ length: variations }, (_, at) => (
                    <Checkbox
                      key={at}
                      size="sm"
                      label={String(at + 1)}
                      aria-label={t('insertsVariationTab', { number: at + 1 })}
                      checked={selected.includes(at)}
                      onChange={on => toggle(at, on)}
                    />
                  ))}
                </div>
              </li>
            )}
            <li className="montage-row">
              <span className="montage-row-label">{t('montageFolder')}</span>
              <Button
                size="sm"
                variant="ghost"
                className="montage-row-value"
                trailing={<ChevronDown size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />}
                title={onSpace ? undefined : (model.folder ?? undefined)}
                disabled={!onSpace && !model.chooseFolder}
                onClick={onSpace ? onPickFolder : (model.chooseFolder ?? undefined)}
              >
                {onSpace
                  ? (model.destination?.name ?? t('studioRoot'))
                  : model.folder
                    ? nameOfFolder(model.folder)
                    : t('studioDownloads')}
              </Button>
            </li>
            <StitchField
              teamId={teamId}
              on={stitching.on}
              onChange={stitching.setOn}
              ask={stitching.ask}
              onAsk={stitching.setAsk}
              onReady={setStitchReady}
              settings={settings}
              onSettings={setSettings}
            />
          </ul>
          {agent ?? (!onSpace && stitching.on ? stitchAgent : null) ?? (
            <Button
              block
              color="primary"
              disabled={!settle && (selected.length === 0 || held !== null)}
              onClick={() => {
                if (settle) return setSettings(true);
                model.start(selected);
                setChosen(null);
              }}
            >
              {settle
                ? t('studioStitchSettle')
                : selected.length > 1
                  ? t('montageExportMany', { count: selected.length })
                  : t('insertsExport')}
            </Button>
          )}
        </div>
        {(held || running || waiting.length > 0 || results.length > 0) && (
          <ul className="montage-export-list">
            {held && (
              <li className="montage-export-row">
                <Thumb library={library} file={cover} />
                <span className="montage-source-copy">
                  <span className="montage-muted">
                    {t('montageExportUpload', { percent: held.percent })}
                  </span>
                </span>
                <IconButton size="sm" label={t('cancel')} onClick={held.cancel}>
                  <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                </IconButton>
              </li>
            )}
            {running && (
              <li>
                <RunningRow run={running} library={library} cover={cover} />
                <span className="montage-muted montage-export-leave">
                  {t('montageExportLeave')}
                </span>
              </li>
            )}
            {waiting.map(({ key, variation, stitching: stitch }) => (
              <li key={key} className="montage-export-row">
                <Thumb library={library} file={cover} />
                <span className="montage-source-copy">
                  <strong>{t('insertsVariationTab', { number: variation + 1 })}</strong>
                  <span className="montage-muted">
                    {[stitch && t('studioStitch'), t('montageExportWaiting')]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </span>
                <IconButton size="sm" label={t('cancel')} onClick={() => model.drop(key)}>
                  <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                </IconButton>
              </li>
            ))}
            {(all ? results : results.slice(0, RESULTS_SHOWN)).map(result => (
              <li key={result.id}>
                <ResultRow result={result} library={library} cover={cover} language={language} />
              </li>
            ))}
            {!all && results.length > RESULTS_SHOWN && (
              <li>
                <Button size="sm" variant="ghost" block onClick={() => setAll(true)}>
                  {t('catalogImagesShowMore')}
                </Button>
              </li>
            )}
          </ul>
        )}
      </Popover>
    </>
  );
}

function RunningRow({
  run,
  library,
  cover
}: {
  run: ExportRun;
  library: MediaLibrary;
  cover: string | null;
}) {
  const { t } = useI18n();
  const text = [
    run.stopping ? t('studioStopping') : run.label,
    run.percent !== null && `${Math.round(run.percent)}%`,
    run.leftSeconds !== null && t('studioLeft', { count: Math.max(1, Math.round(run.leftSeconds)) })
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <div className="montage-export-row is-running">
      <Thumb library={library} file={cover} />
      <span className="montage-source-copy">
        <strong>{t('insertsVariationTab', { number: run.variation + 1 })}</strong>
        <span className="montage-muted">{text}</span>
        <Progress
          value={run.percent === null ? undefined : run.percent}
          size="xs"
          color="primary"
          decorative
        />
      </span>
      {run.cancel && (
        <IconButton size="sm" label={t('cancel')} onClick={run.cancel}>
          <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </IconButton>
      )}
    </div>
  );
}

function ResultRow({
  result,
  library,
  cover,
  language
}: {
  result: ExportResult;
  library: MediaLibrary;
  cover: string | null;
  language: string;
}) {
  const { t } = useI18n();
  const failed = result.state === 'failed';
  const title = result.text || t(result.state === 'canceled' ? 'studioCanceled' : 'studioFailed');
  return (
    <div className={`montage-export-row${failed ? ' is-failed' : ''}`}>
      <Thumb library={library} file={result.materialId ?? cover} />
      <span className="montage-source-copy">
        <strong>{result.state === 'done' ? <FileName name={title} /> : title}</strong>
        <span className="montage-muted">
          {t('insertsVariationTab', { number: result.variation + 1 })} ·{' '}
          {formatMoment(result.at, language)}
        </span>
      </span>
      <span className="montage-export-does">
        {result.stitch && (
          <IconButton
            size="sm"
            label={t(result.state === 'done' ? 'stitcherOpStitch' : 'retry')}
            onClick={result.stitch}
          >
            {result.state === 'done' ? (
              <Replace size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            ) : (
              <RotateCw size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            )}
          </IconButton>
        )}
        {result.href && (
          <Link
            // The same press as «Show in folder» of a file on this computer, and the same look.
            className="ui-icon-button ui-icon-button--sm ui-color-neutral"
            href={result.href}
            aria-label={t('studioFolder')}
            title={t('studioFolder')}
            onClick={event => internalLink(event, result.href ?? '')}
          >
            <Folder size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
          </Link>
        )}
        {!result.href && result.show && (
          <IconButton size="sm" label={t('studioFolder')} onClick={result.show}>
            <Folder size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
          </IconButton>
        )}
      </span>
    </div>
  );
}

/** The frame of a file of the space: of the video itself, or of the one it is made from. */
function Thumb({ library, file }: { library: MediaLibrary; file: string | null }) {
  const picture = useTile(library, file);
  return picture ? (
    <span className="montage-thumb" style={{ backgroundImage: `url("${picture}")` }} />
  ) : (
    <span className="montage-thumb is-empty">
      <FileVideo size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
    </span>
  );
}
