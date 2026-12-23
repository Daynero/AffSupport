import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  LANDING_ERROR_CODES,
  LANDING_MEDIA_PROGRESS_SHARE,
  knownErrorCode,
  type LandingAsset,
  type LandingErrorCode,
  type LandingJob,
  type LandingState
} from '@video-compressor/shared';
import { landingPreviewPath } from '../api/client';
import { useSubresourceUrl } from '../api/useSubresourceUrl';
import { formatSize } from '../format';
import type { Language, TranslationKey, Translate } from '../i18n';
import { FileFacts, FileFailure, FileRow, FileRun, FileSizes } from '../components/FileRow';
/* The compressor's own set, at the compressor's own size: every action on a card wears
   the icon that action wears everywhere else in Soty. */
import {
  Ban,
  ChevronDown,
  ExternalLink,
  FolderOpen,
  Pause,
  Play,
  RefreshCw,
  Trash2
} from 'lucide-react';
import { SotyLoader } from '../components/SotyLoader';
import { ImageCompareModal } from './ImageCompareModal';
import { Button, Collapse, IconButton, Progress, SegmentedControl } from '../components/ui/index';

export function LandingJobCard({
  job,
  connected,
  running,
  language,
  onStart,
  onReset,
  onReveal,
  onPause,
  onStop,
  onRepeat,
  selected,
  onSelect,
  t
}: {
  job: NonNullable<LandingState['job']>;
  connected: boolean;
  running: boolean;
  language: Language;
  onStart: () => void;
  onReset: () => void;
  onReveal: (action: 'open' | 'reveal') => void;
  /** Hold the run where it is, or let it go again — absent when the tool cannot. */
  onPause?: (paused: boolean) => void;
  /** Abandon a run in flight. Not the same as removing the row, which a run refuses. */
  onStop?: () => void;
  /** Prepare this landing again from where it came from; absent when it cannot be. */
  onRepeat?: () => void;
  /** Part of the toolbar's selection. Absent while the landing is running. */
  selected?: boolean;
  onSelect?: (selected: boolean, shiftKey: boolean) => void;
  t: Translate;
}) {
  const listId = useId();
  const [expanded, setExpanded] = useState(false);
  const [listMounted, setListMounted] = useState(false);
  const [comparisonId, setComparisonId] = useState<string | null>(null);
  const [filter, setFilter] = useState<'all' | 'skipped'>('all');
  const [sort, setSort] = useState<'saving' | 'size'>('saving');
  /*
   * The order the disk was walked in is nobody's idea of useful.
   *
   * A landing of twenty-two files opens on whichever one happened to be first, and the rows
   * worth looking at — the biggest win, the one left untouched — are somewhere in the scroll.
   * Sorted by what was saved, the list answers "did this work" from the top; sorted by size,
   * it answers "where is the weight". While the run is going the order stays as it was, so
   * rows do not jump under the cursor as each file finishes.
   */
  /*
   * The folder every file is in, when there is only one.
   *
   * Most landings keep their media in a single `assets/`, and printing it beside twenty-two
   * file names says the same word twenty-two times. Said once above the list it is still
   * there, and the names have the row to themselves.
   */
  const sharedFolder = useMemo(() => {
    const folders = new Set(
      job.assets.map(asset => {
        const parts = (asset.newRelPath ?? asset.relPath).split('/');
        parts.pop();
        return parts.join('/');
      })
    );
    const only = folders.size === 1 ? [...folders][0] : null;
    return only ? only : null;
  }, [job.assets]);

  const listedAssets = useMemo(() => {
    const rows = job.assets.filter(item => filter === 'all' || item.status === 'skipped');
    if (job.status === 'processing' || job.status === 'queued') return rows;
    /* By the figure the row actually shows. Ordering by bytes saved is the more useful
       question — where the win came from — but the column the eye reads is the percentage,
       and a leading column that jumps 97, 94, 92, 94 looks broken however good the order
       behind it is. "By size" answers the other question, and answers it visibly. */
    return [...rows].sort((a, b) =>
      sort === 'size'
        ? (b.optimizedSize ?? b.originalSize) - (a.optimizedSize ?? a.originalSize)
        : (b.savedPercent ?? 0) - (a.savedPercent ?? 0)
    );
  }, [job.assets, job.status, filter, sort]);
  const comparisonTrigger = useRef<HTMLElement | null>(null);

  useEffect(() => {
    setExpanded(false);
    setListMounted(false);
    setComparisonId(null);
  }, [job.id]);

  const openComparison = useCallback((assetId: string, trigger: HTMLElement) => {
    comparisonTrigger.current = trigger;
    setComparisonId(assetId);
  }, []);
  const closeComparison = useCallback(() => setComparisonId(null), []);
  const comparisonAsset = comparisonId
    ? (job.assets.find(asset => asset.id === comparisonId) ?? null)
    : null;
  const completed = job.status === 'completed';
  const failed = job.status === 'failed';
  const cancelled = job.status === 'cancelled';
  const ready = job.status === 'ready';
  const queued = job.status === 'queued';
  const progress = landingJobProgress(job);
  const currentAsset = currentLandingAsset(job);
  const completedAssets = job.completedAssets ?? terminalCount(job.assets);
  const totalAssets = job.totalAssets || job.assets.length;
  const canExpand = job.assets.length > 0;
  const toggleList = () => {
    if (!canExpand) return;
    const next = !expanded;
    if (next) setListMounted(true);
    setExpanded(next);
  };

  const busy = running || queued || job.status === 'preparing';
  const name = job.name || t('landingPreparing');
  const originalSize =
    job.originalMediaSize || job.assets.reduce((sum, asset) => sum + asset.originalSize, 0);
  const sizes = originalSize > 0 ? formatSize(originalSize, language) : null;
  const small = { size: 16, strokeWidth: 1.75, 'aria-hidden': true } as const;
  const icon = { size: 18, strokeWidth: 1.75, 'aria-hidden': true } as const;

  return (
    <>
      <FileRow
        tone={failed ? 'fail' : busy ? 'run' : completed ? 'done' : 'idle'}
        name={name}
        badge={<LandingBatchStatus job={job} running={running} t={t} />}
        meta={
          <FileFacts
            items={[
              {
                label: t('landingAssetsTitle'),
                value: t(job.sourceKind === 'zip' ? 'landingSourceZip' : 'landingSourceFolder')
              },
              ...(totalAssets > 0
                ? [
                    {
                      label: t('landingOverallProgress'),
                      value:
                        running || completed || failed || cancelled
                          ? t('landingProcessedCount', {
                              done: completedAssets,
                              total: totalAssets
                            })
                          : t('landingFilesCount', { count: totalAssets })
                    }
                  ]
                : [])
            ]}
          />
        }
        selected={selected === true}
        onSelected={onSelect ?? null}
        selectLabel={t('landingSelectOne', { name })}
        actionsLabel={t('fileActions', { name })}
        middle={
          busy ? (
            <FileRun
              label={t('landingOverallProgress')}
              value={progress ?? undefined}
              flowing={running && !job.paused}
              note={
                <>
                  {/* The phase is spoken; the file under work changes far too often for that. */}
                  <span aria-live="polite">
                    {job.paused ? t('jobPaused') : landingPhaseLabel(job, t)}
                  </span>
                  {currentAsset && (
                    <span className="file-row-output" title={currentAsset.relPath}>
                      {currentAsset.relPath}
                    </span>
                  )}
                </>
              }
            />
          ) : failed ? (
            <FileFailure>{t(landingFailureKey(job))}</FileFailure>
          ) : completed ? (
            <FileSizes
              from={formatSize(job.originalMediaSize, language)}
              to={formatSize(job.optimizedMediaSize, language)}
              percent={job.savedBytes > 0 ? job.savedPercent : null}
              percentLabel={t('landingSavedBytes', { size: formatSize(job.savedBytes, language) })}
            />
          ) : (
            sizes && <FileSizes from={sizes} />
          )
        }
        actions={
          <>
            {/* Same button, same place, same words as a compression: a landing is the same
                kind of long local work. */}
            {running && onPause && (
              <IconButton
                variant="outline"
                label={t(job.paused ? 'jobResume' : 'jobPause')}
                disabled={!connected}
                onClick={() => onPause(!job.paused)}
              >
                {job.paused ? <Play {...small} /> : <Pause {...small} />}
              </IconButton>
            )}
            {running && onStop && (
              <IconButton
                color="error"
                label={t('teamQueueStopNow')}
                disabled={!connected}
                onClick={onStop}
              >
                <Ban {...small} />
              </IconButton>
            )}
            {/* Secondary inside a row: the page's one primary action is the toolbar's. */}
            {ready && (
              <Button
                color="neutral"
                variant="outline"
                size="sm"
                disabled={!connected || job.assets.length === 0}
                leading={<Play {...small} />}
                onClick={onStart}
              >
                {t('landingOptimizeButton')}
              </Button>
            )}
            {completed && job.outputPath && (
              <>
                <Button
                  color="neutral"
                  variant="outline"
                  size="sm"
                  disabled={!connected}
                  leading={<ExternalLink {...small} />}
                  onClick={() => onReveal('open')}
                >
                  {t('landingOpenResult')}
                </Button>
                <IconButton
                  label={t('landingShowResult')}
                  disabled={!connected}
                  onClick={() => onReveal('reveal')}
                >
                  <FolderOpen {...icon} />
                </IconButton>
              </>
            )}
            {/* Offered only while the landing it came from is still on the machine. */}
            {(completed || failed || cancelled) && job.repeatable && onRepeat && (
              <IconButton label={t('landingRepeat')} disabled={!connected} onClick={onRepeat}>
                <RefreshCw {...icon} />
              </IconButton>
            )}
            {/* Including `preparing`: a landing whose upload died has no other way out. */}
            {!running && (
              <IconButton
                color="error"
                label={t('landingRemove')}
                disabled={!connected}
                onClick={onReset}
              >
                <Trash2 {...icon} />
              </IconButton>
            )}
          </>
        }
      >
        {(canExpand || completed) && (
          <div className="landing-row-details">
            {completed && <LandingSuccessSummary job={job} language={language} t={t} />}
            {canExpand && (
              <Button
                color="neutral"
                variant="ghost"
                size="sm"
                className="landing-files-toggle"
                aria-label={`${t(expanded ? 'landingCollapseAssets' : 'landingExpandAssets')}: ${name}`}
                aria-expanded={expanded}
                aria-controls={listId}
                leading={<ChevronDown {...small} />}
                onClick={toggleList}
              >
                {t(expanded ? 'landingCollapseAssets' : 'landingExpandAssets')}
              </Button>
            )}
            {canExpand && (
              <Collapse open={expanded} className="landing-assets-collapse">
                {listMounted && (
                  <div
                    id={listId}
                    className="landing-assets-list"
                    role="region"
                    aria-label={t('landingAssetsTitle')}
                  >
                    <LandingAssetControls
                      total={job.assets.length}
                      sortable={job.status !== 'processing' && job.status !== 'queued'}
                      sharedFolder={sharedFolder}
                      skipped={job.assets.filter(item => item.status === 'skipped').length}
                      filter={filter}
                      sort={sort}
                      onFilter={setFilter}
                      onSort={setSort}
                      t={t}
                    />
                    {listedAssets.map(asset => (
                      <LandingAssetRow
                        key={asset.id}
                        jobId={job.id}
                        asset={asset}
                        current={asset.id === currentAsset?.id}
                        hideFolder={sharedFolder !== null}
                        language={language}
                        onCompare={openComparison}
                        t={t}
                      />
                    ))}
                  </div>
                )}
              </Collapse>
            )}
          </div>
        )}
      </FileRow>

      {/* Outside the row: it contains its own painting, which would trap a fixed dialog. */}
      {comparisonAsset?.preview?.available && (
        <ImageCompareModal
          jobId={job.id}
          asset={comparisonAsset}
          language={language}
          returnFocus={comparisonTrigger.current}
          onClose={closeComparison}
          t={t}
        />
      )}
    </>
  );
}

const FAILURE_KEYS: Record<LandingErrorCode, TranslationKey> = {
  LANDING_WORKSPACE_LOST: 'landingErrorWorkspaceLost',
  MEDIA_TOOL_UNAVAILABLE: 'errorToolUnavailable',
  DISK_FULL: 'errorDiskFull',
  DESTINATION_NOT_WRITABLE: 'landingErrorDestination',
  LANDING_OPTIMIZE_FAILED: 'landingErrorOptimize',
  LANDING_REWRITE_FAILED: 'landingErrorRewrite',
  LANDING_PACKAGE_FAILED: 'landingErrorPackage'
};

/** Never the agent's own text. An older agent put the code itself in `error`. */
function landingFailureKey(job: LandingJob): TranslationKey {
  const code = knownErrorCode(LANDING_ERROR_CODES, job.errorCode ?? job.error);
  return code ? landingErrorKey(code) : 'landingErrorUnknown';
}

export const landingErrorKey = (code: LandingErrorCode): TranslationKey => FAILURE_KEYS[code];

/**
 * What the list is showing, and in what order.
 *
 * Two questions, two controls: "everything or only what was left alone", and "sorted by what
 * was saved or by what still weighs". The counters in the summary above are the same numbers;
 * these are where they become something to press.
 */
/**
 * The one file that decides how heavy the result is.
 *
 * A landing of twenty-two files came out at 2.58 MB, and 1.66 MB of that was a single image
 * the run had left alone — two thirds of the finished weight, sitting seventh in a list of
 * twenty-two, styled exactly like everything else. The summary counts what was done; this
 * says where what is left actually is, and only when one file dominates enough to be worth
 * saying: a third of the result is a fact, a twentieth is trivia.
 */
function LandingHeaviest({
  job,
  language,
  t
}: {
  job: LandingJob;
  language: Language;
  t: Translate;
}) {
  const heaviest = job.assets.reduce<LandingAsset | null>((worst, asset) => {
    const weight = asset.optimizedSize ?? asset.originalSize;
    const best = worst ? (worst.optimizedSize ?? worst.originalSize) : -1;
    return weight > best ? asset : worst;
  }, null);
  if (!heaviest || job.optimizedMediaSize <= 0) return null;
  const weight = heaviest.optimizedSize ?? heaviest.originalSize;
  const share = Math.round((weight / job.optimizedMediaSize) * 100);
  if (share < 33) return null;
  const untouched = heaviest.status === 'skipped';
  return (
    <p className={`landing-heaviest ${untouched ? 'is-untouched' : ''}`.trim()}>
      {t(untouched ? 'landingHeaviestUntouched' : 'landingHeaviest', {
        // The name it has now, not the one it arrived with: the line points at a file the
        // person can go and find.
        name: (heaviest.newRelPath ?? heaviest.relPath).split('/').pop() ?? heaviest.fileName,
        share,
        size: formatSize(weight, language)
      })}
    </p>
  );
}

function LandingAssetControls({
  total,
  sortable,
  sharedFolder,
  skipped,
  filter,
  sort,
  onFilter,
  onSort,
  t
}: {
  total: number;
  /** False while the run is going, when the list deliberately keeps its walked order. */
  sortable: boolean;
  /** Printed once here when every file lives in it, instead of on every row. */
  sharedFolder: string | null;
  skipped: number;
  filter: 'all' | 'skipped';
  sort: 'saving' | 'size';
  onFilter: (value: 'all' | 'skipped') => void;
  onSort: (value: 'saving' | 'size') => void;
  t: Translate;
}) {
  /* Under a dozen rows the filters and the sort are furniture — but the folder every file
     lives in is not, and suppressing this row suppressed that too, so a seven-file landing
     showed the folder nowhere at all. */
  if (total < 8) {
    return sharedFolder ? (
      <div className="landing-asset-controls">
        <span className="landing-shared-folder">{sharedFolder}/</span>
      </div>
    ) : null;
  }
  return (
    <div className="landing-asset-controls">
      {/* Where the files are and which of them are shown belong together on the left; the
          order they are shown in belongs on the right. */}
      <div className="landing-asset-scope">
        {sharedFolder && <span className="landing-shared-folder">{sharedFolder}/</span>}
        <SegmentedControl
          className="landing-asset-filters"
          size="xs"
          label={t('landingAssetFilterLabel')}
          value={filter}
          onChange={onFilter}
          options={[
            {
              value: 'all' as const,
              title: `${t('landingAssetFilterAll')} ${total}`,
              label: (
                <>
                  {t('landingAssetFilterAll')} <b>{total}</b>
                </>
              )
            },
            ...(skipped > 1
              ? [
                  {
                    value: 'skipped' as const,
                    title: `${t('landingAssetFilterSkipped')} ${skipped}`,
                    label: (
                      <>
                        {t('landingAssetFilterSkipped')} <b>{skipped}</b>
                      </>
                    )
                  }
                ]
              : [])
          ]}
        />
      </div>
      {/* Off while the run is going: the list holds the order it was walked in so rows do
          not jump under the cursor as each file finishes, and a control that visibly
          responds while changing nothing is worse than one that says it cannot. */}
      <SegmentedControl
        className="landing-asset-filters"
        size="xs"
        label={t('landingAssetSortLabel')}
        value={sort}
        disabled={!sortable}
        onChange={onSort}
        options={[
          { value: 'saving' as const, label: t('landingAssetSortSaving') },
          { value: 'size' as const, label: t('landingAssetSortSize') }
        ]}
      />
    </div>
  );
}

function LandingSuccessSummary({
  job,
  language,
  t
}: {
  job: LandingJob;
  language: Language;
  t: Translate;
}) {
  return (
    <>
      <LandingHeaviest job={job} language={language} t={t} />
      <dl className="landing-success-metrics">
        <div>
          <dt>{t('landingImagesOptimized')}</dt>
          <dd>{job.imagesOptimized}</dd>
        </div>
        {/* A zero where there were no videos at all reads as "it failed at videos". */}
        {job.assets.some(asset => asset.type === 'video') && (
          <div>
            <dt>{t('landingVideosOptimized')}</dt>
            <dd>{job.videosOptimized}</dd>
          </div>
        )}
        <div>
          <dt>{t('landingFilesSkipped')}</dt>
          <dd>{job.filesSkipped}</dd>
        </div>
        {job.filesFailed > 0 && (
          <div className="is-warning">
            <dt>{t('landingFilesFailed')}</dt>
            <dd>{job.filesFailed}</dd>
          </div>
        )}
        <div>
          <dt>{t('landingReferencesUpdated')}</dt>
          <dd>{job.referencesUpdated}</dd>
        </div>
      </dl>
    </>
  );
}

/**
 * The row's text, as a button when there is something to open and a plain block when there is
 * not.
 *
 * Described rather than relabelled: an `aria-label` replaces an element's contents, so the
 * saving and both sizes went unread for exactly the rows that had them. The title is the
 * hover hint; the row's own words are its name.
 */
function RowCopy({
  openable,
  title,
  onOpen,
  children
}: {
  openable: boolean;
  title: string;
  onOpen: (trigger: HTMLElement) => void;
  children: ReactNode;
}) {
  if (!openable) return <div className="landing-asset-copy">{children}</div>;
  return (
    <Button
      color="neutral"
      variant="ghost"
      className="landing-asset-copy is-openable"
      title={title}
      onClick={event => onOpen(event.currentTarget)}
    >
      {children}
    </Button>
  );
}

function LandingAssetRow({
  jobId,
  asset,
  current,
  hideFolder,
  language,
  onCompare,
  t
}: {
  jobId: string;
  asset: LandingAsset;
  current: boolean;
  /** True when the list already says which folder every file is in. */
  hideFolder: boolean;
  language: Language;
  onCompare: (assetId: string, trigger: HTMLElement) => void;
  t: Translate;
}) {
  const displayPath = asset.newRelPath ?? asset.relPath;
  const pathParts = displayPath.split('/');
  const fileName = pathParts.pop() ?? asset.fileName;
  const parentPath = pathParts.join('/');
  const openable = asset.type === 'image' && asset.preview?.available === true;
  /* Only when the name itself changed. An extension swapped by the conversion — `hero.png`
     to `hero.webp` — is not news; `hero.png` becoming `img7.webp` is. */
  const originalName = asset.relPath.split('/').pop() ?? asset.fileName;
  const stem = (name: string) => name.slice(0, name.lastIndexOf('.') + 1 || undefined);
  const renamedFrom = stem(originalName) !== stem(fileName) ? originalName : null;
  return (
    <article
      className={`landing-asset-item is-${asset.status} ${current ? 'is-current' : ''}`.trim()}
    >
      <div className="landing-asset-visual">
        {asset.type === 'image' && asset.preview?.available ? (
          <ImagePreviewThumbnail
            jobId={jobId}
            asset={asset}
            onOpen={trigger => onCompare(asset.id, trigger)}
            t={t}
          />
        ) : (
          <span className={`landing-asset-glyph is-${asset.type}`} aria-hidden="true">
            <AssetIcon type={asset.type} />
          </span>
        )}
      </div>

      {/* The name and its numbers open the comparison too. The thumbnail alone was a 44px
          target on a row six hundred wide, and nothing about the name suggested it was one.

          One copy of the contents, wrapped in whichever element the row deserves. Two branches
          of identical markup had already cost this file one fix written twice. */}
      <RowCopy
        openable={openable}
        title={t('landingAssetOpen', { name: fileName })}
        onOpen={trigger => onCompare(asset.id, trigger)}
      >
        {/* No type tag: the thumbnail beside it has already said what kind of file this is,
            on every row, twenty-two times. */}
        <div className="landing-asset-name-line">
          {/* A renumbered file keeps a trace of the name it arrived with. Without it the list
              says `img7.webp` and nothing else, and the person who asked for the renumbering
              is the one who most needs to know which file that was. */}
          {renamedFrom && (
            <span className="landing-asset-was" title={asset.relPath}>
              {renamedFrom}
              <i aria-hidden="true">→</i>
            </span>
          )}
          <h3 title={displayPath}>{fileName}</h3>
          {parentPath && !hideFolder && (
            <span className="landing-asset-path" title={parentPath}>
              {parentPath}
            </span>
          )}
        </div>
        <div className="landing-asset-sizes">
          {/* The percentage leads and the two figures follow it quietly: on a list this long
              the third number is the one that is scanned, and it is the one derived from the
              other two. */}
          {asset.status === 'optimized' &&
            asset.optimizedSize !== null &&
            asset.savedPercent !== null &&
            asset.savedPercent > 0 && (
              <span className="landing-saved">
                {t('landingSaved', { value: asset.savedPercent })}
              </span>
            )}
          <span className="landing-asset-bytes">
            {formatSize(asset.originalSize, language)}
            {asset.status === 'optimized' && asset.optimizedSize !== null && (
              <>
                <i aria-hidden="true">→</i>
                {formatSize(asset.optimizedSize, language)}
              </>
            )}
          </span>
          {asset.note && <span className="landing-note">{localizedNote(asset.note, t)}</span>}
        </div>
      </RowCopy>

      {/* A badge on every row that says "optimized" is a badge that says nothing. It stays for
          the outcomes that are not the ordinary one — left alone, failed, still running. */}
      {asset.status !== 'optimized' && (
        <div className="landing-asset-state">
          <span className={`status-badge ${landingStatusClass(asset.status)}`}>
            {asset.status === 'processing' && <SotyLoader size={15} />}
            {t(landingStatusKey(asset.status))}
          </span>
        </div>
      )}

      {asset.status === 'processing' && (
        <div className="landing-asset-progress">
          <Progress
            value={asset.progress ?? undefined}
            label={t('landingStatusProcessing')}
            flowing
          />
          {asset.progress !== null && <strong>{Math.round(asset.progress)}%</strong>}
        </div>
      )}
    </article>
  );
}

function ImagePreviewThumbnail({
  jobId,
  asset,
  onOpen,
  t
}: {
  jobId: string;
  asset: LandingAsset;
  onOpen: (trigger: HTMLElement) => void;
  t: Translate;
}) {
  const comparison = asset.preview?.comparison === true;
  const [beforeVariant, setBeforeVariant] = useState<'thumbnail' | 'full' | 'failed'>('thumbnail');
  const [afterVariant, setAfterVariant] = useState<'thumbnail' | 'full' | 'failed'>('thumbnail');
  // Ticketed rather than token-carrying: these end up in <img src>, which is
  // the one place a URL is guaranteed to be logged and referred.
  const before = useSubresourceUrl(landingPreviewPath(jobId, asset.id, 'before'), {
    variant: beforeVariant === 'full' ? 'full' : 'thumbnail'
  });
  const after = useSubresourceUrl(landingPreviewPath(jobId, asset.id, 'after'), {
    variant: afterVariant === 'full' ? 'full' : 'thumbnail'
  });
  const retryFull = (
    variant: 'thumbnail' | 'full' | 'failed',
    setVariant: (value: 'thumbnail' | 'full' | 'failed') => void
  ) => setVariant(variant === 'thumbnail' ? 'full' : 'failed');
  if (beforeVariant === 'failed' || (comparison && afterVariant === 'failed')) {
    return (
      <span className="landing-asset-glyph is-image" aria-hidden="true">
        <AssetIcon type="image" />
      </span>
    );
  }
  return (
    <Button
      color="neutral"
      variant="ghost"
      className={`landing-preview-thumbnail ${comparison ? 'is-comparison' : 'is-single'}`}
      /* Out of the tab order: the name and numbers beside it open the same comparison with a
         better label, and two adjacent stops per row is forty-four for a landing of
         twenty-two files. It stays a mouse target, and stays named for anyone who lands on
         it another way. */
      tabIndex={-1}
      aria-label={t(comparison ? 'landingPreviewOpen' : 'landingPreviewOpenSingle', {
        name: asset.fileName
      })}
      onClick={event => onOpen(event.currentTarget)}
    >
      {/* Nothing is mounted until there is a URL. An empty `src` is not "nothing yet" to a
          browser: it re-requests the document and fires `error`, which here retried the
          thumbnail as a full-size image and then gave up on it altogether — a slow ticket
          turning into a thumbnail that never appeared. */}
      {comparison ? (
        <>
          {after && (
            <img
              src={after}
              alt=""
              loading="lazy"
              draggable={false}
              onError={() => retryFull(afterVariant, setAfterVariant)}
            />
          )}
          <span aria-hidden="true">
            {before && (
              <img
                src={before}
                alt=""
                loading="lazy"
                draggable={false}
                onError={() => retryFull(beforeVariant, setBeforeVariant)}
              />
            )}
          </span>
          <i aria-hidden="true" />
        </>
      ) : (
        before && (
          <img
            src={before}
            alt=""
            loading="lazy"
            draggable={false}
            onError={() => retryFull(beforeVariant, setBeforeVariant)}
          />
        )
      )}
    </Button>
  );
}

function LandingBatchStatus({
  job,
  running,
  t
}: {
  job: LandingJob;
  running: boolean;
  t: Translate;
}) {
  const finalizing = job.phase === 'rewriting' || job.phase === 'packaging';
  const label =
    job.status === 'preparing'
      ? t('landingPreparing')
      : job.status === 'ready'
        ? t('landingReadyStatus')
        : job.status === 'queued'
          ? t('landingStatusQueued')
          : job.status === 'completed'
            ? t('landingStatusDone')
            : job.status === 'failed'
              ? t('landingStatusFailed')
              : job.status === 'cancelled'
                ? /* Its own word: the shared one reads "Not compressed", which is the
                   compressor talking about a video, not this tool about a landing. */
                  t('landingStatusCancelled')
                : finalizing
                  ? t('landingStatusFinalizing')
                  : t('landingStatusProcessing');
  const statusClass =
    job.status === 'completed'
      ? 'status-completed'
      : job.status === 'failed'
        ? 'status-failed'
        : job.status === 'cancelled'
          ? 'status-cancelled'
          : job.status === 'ready'
            ? 'status-ready'
            : job.status === 'queued'
              ? 'status-queued'
              : 'status-processing';
  return (
    <span className={`status-badge ${statusClass}`}>
      {running && <SotyLoader size={15} />}
      {job.status === 'completed' && <CheckIcon />}
      {label}
    </span>
  );
}

export function landingJobProgress(job: LandingJob): number | null {
  if (job.status === 'preparing') return null;
  if (job.status === 'completed') return 100;
  if (typeof job.progress === 'number') return Math.min(100, Math.max(0, job.progress));
  if (!job.assets.length) return 0;
  /*
   * Only for an agent too old to send its own figure, and on the agent's own scale.
   *
   * The media pass ends at 88 because two phases follow it — rewriting every reference, then
   * writing the result — and a bar that reaches 100 while a landing is still being copied is
   * a bar that lies. Reading `MEDIA_SHARE` here rather than repeating the number keeps the
   * fallback and the agent from drifting into two different accounts of the same run.
   */
  const completed = terminalCount(job.assets);
  const active = job.assets.find(asset => asset.status === 'processing');
  const fraction = active?.progress ? active.progress / 100 : 0;
  return Math.min(
    LANDING_MEDIA_PROGRESS_SHARE,
    ((completed + fraction) / job.assets.length) * LANDING_MEDIA_PROGRESS_SHARE
  );
}

function currentLandingAsset(job: LandingJob) {
  return (
    job.assets.find(asset => asset.id === job.currentAssetId) ??
    job.assets.find(asset => asset.status === 'processing') ??
    null
  );
}

function terminalCount(assets: LandingAsset[]) {
  return assets.filter(asset => ['optimized', 'skipped', 'failed'].includes(asset.status)).length;
}

function landingPhaseLabel(job: LandingJob, t: Translate) {
  if (job.status === 'preparing') return t('landingPreparing');
  if (job.phase === 'queued') return t('landingPhaseQueued');
  if (job.phase === 'rewriting') return t('landingPhaseRewriting');
  if (job.phase === 'packaging') {
    return t(job.settings.archive ? 'landingPhasePackagingZip' : 'landingPhasePackagingFolder');
  }
  if (job.phase === 'failed') return t('landingPhaseFailed');
  return t('landingPhaseOptimizing');
}

function landingStatusKey(status: LandingAsset['status']): TranslationKey {
  const map: Record<LandingAsset['status'], TranslationKey> = {
    pending: 'landingStatusPending',
    processing: 'landingStatusProcessing',
    optimized: 'landingStatusOptimized',
    skipped: 'landingStatusSkipped',
    failed: 'landingStatusFailed'
  };
  return map[status];
}

/* A kept file used to wear the amber of a cancelled job. It is a correct outcome — the run
   looked and decided the original was better — so it wears the neutral of a plain statement. */
function landingStatusClass(status: LandingAsset['status']): string {
  const map: Record<LandingAsset['status'], string> = {
    pending: 'status-queued',
    processing: 'status-processing',
    optimized: 'status-completed',
    skipped: 'status-kept',
    failed: 'status-failed'
  };
  return map[status];
}

/**
 * The note a row shows, and what to do with one nobody wrote a sentence for.
 *
 * Falling through to "could not be processed" was wrong twice over. A file excluded by a
 * switch the person themselves set is not a failure, and every one of them read as broken.
 * And a genuine failure carries the reason the run recorded — which the fall-through threw
 * away, leaving nothing to diagnose from.
 */
function localizedNote(note: string, t: Translate): string {
  const map: Record<string, TranslationKey> = {
    'already-optimized': 'noteAlreadyOptimized',
    'no-gain': 'noteNoGain',
    'name-collision': 'noteNameCollision',
    'animated-safe': 'noteAnimatedSafe',
    'vector-safe': 'noteVectorSafe',
    'images-off': 'noteImagesOff',
    'videos-off': 'noteVideosOff'
  };
  const key = map[note];
  if (key) return t(key);
  // Whatever the run actually said. A short machine word on its own tells nobody anything,
  // so it is introduced; a whole sentence stands by itself.
  // Capped: an FFmpeg stderr blob has spaces too, and a row is not the place for a paragraph.
  const readable = note.length > 140 ? `${note.slice(0, 139)}…` : note;
  return readable.includes(' ') ? readable : `${t('noteFailedGeneric')} (${readable})`;
}

function AssetIcon({ type }: { type: LandingAsset['type'] }) {
  return type === 'image' ? (
    <svg viewBox="0 0 28 28" focusable="false">
      <rect x="4" y="5" width="20" height="18" rx="3" />
      <circle cx="10" cy="11" r="2" />
      <path d="m6.5 20 5-5 3.5 3 2.5-2.5 4 4.5" />
    </svg>
  ) : (
    <svg viewBox="0 0 28 28" focusable="false">
      <rect x="4" y="6" width="15" height="16" rx="3" />
      <path d="m19 11 5-3v12l-5-3z" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg className="status-check" width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
      <path d="m3.5 8.5 3 3 6-7" fill="none" stroke="currentColor" strokeWidth="2" />
    </svg>
  );
}
