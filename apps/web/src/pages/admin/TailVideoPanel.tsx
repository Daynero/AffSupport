import { Film } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState, type DragEvent } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  FadeImage,
  FileTrigger,
  Progress
} from '../../components/ui/index';
import { formatDuration, formatStorage } from '../../format';
import { useI18n, type TranslationKey } from '../../i18n';
import {
  abortTailUpload,
  isTailVideoFile,
  tailPool,
  TailUploadError,
  uploadTailVideo,
  type TailPoolVideo,
  type TailUploadJob,
  type TailUploadProblem,
  type TailUploadStage
} from '../../api/tail-pool';
import { TailCopiesPanel } from './TailCopiesPanel';

/**
 * Soty's shared pool of tail videos (086) for the platform owner: the videos a re-stitched video
 * may end with when a space has none of its own, adding new ones (several at a time, by the
 * button or by dropping them on the card) and retiring one. The page prepares and uploads each
 * file itself (`api/tail-pool.ts`); `scripts/restitch-global-videos.mjs` stays for the terminal.
 */

type Item = {
  key: string;
  job: TailUploadJob;
  state: 'waiting' | 'running' | 'done' | 'failed';
  stage: TailUploadStage;
  ratio: number;
  problem: TailUploadProblem | null;
};

const PROBLEM_KEY: Record<TailUploadProblem, TranslationKey> = {
  NOT_VIDEO: 'adminTailErrNotVideo',
  CANNOT_PREPARE: 'adminTailErrCannotPrepare',
  TOO_LARGE: 'adminTailErrTooLarge',
  REFUSED: 'adminTailErrRefused',
  NETWORK: 'adminTailErrNetwork',
  FORBIDDEN: 'adminTailErrForbidden'
};

export function TailVideoPanel() {
  const [videos, setVideos] = useState<TailPoolVideo[] | null>(null);
  const [problem, setProblem] = useState(false);
  const refresh = useCallback(async () => {
    try {
      setVideos(await tailPool.list());
      setProblem(false);
    } catch {
      setProblem(true);
    }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  return (
    <div className="admin-pool">
      <TailUploads onAdded={video => setVideos(list => [video, ...(list ?? [])])} />
      <TailVideoList videos={videos} problem={problem} onChanged={refresh} />
      <TailCopiesPanel videoCount={videos?.length ?? null} />
    </div>
  );
}

function TailUploads({ onAdded }: { onAdded: (video: TailPoolVideo) => void }) {
  const { t } = useI18n();
  const headingId = useId();
  const [items, setItems] = useState<Item[]>([]);
  const [dragging, setDragging] = useState(false);
  const running = useRef(false);
  const queue = useRef<Item[]>([]);
  const controller = useRef<AbortController | null>(null);
  const added = useRef(onAdded);
  added.current = onAdded;
  useEffect(() => () => controller.current?.abort(), []);

  const update = (key: string, patch: Partial<Item>) =>
    setItems(list => list.map(item => (item.key === key ? { ...item, ...patch } : item)));

  // One file at a time: preparing an hour of video already keeps the computer busy.
  const drain = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    try {
      for (let item = queue.current.shift(); item; item = queue.current.shift()) {
        const abort = new AbortController();
        controller.current = abort;
        const key = item.key;
        update(key, { state: 'running', stage: 'prepare', ratio: 0, problem: null });
        try {
          const video = await uploadTailVideo(item.job, {
            signal: abort.signal,
            onProgress: (stage, ratio) => update(key, { stage, ratio })
          });
          update(key, { state: 'done', stage: 'check', ratio: 1 });
          added.current(video);
        } catch (error) {
          if (abort.signal.aborted) continue;
          update(key, {
            state: 'failed',
            problem: error instanceof TailUploadError ? error.problem : 'NETWORK'
          });
        }
      }
    } finally {
      running.current = false;
      controller.current = null;
    }
  }, []);

  const enqueue = (files: File[]) => {
    const fresh = files.map((file, index): Item => ({
      key: `${Date.now()}-${index}-${file.name}`,
      job: { file },
      state: isTailVideoFile(file) ? 'waiting' : 'failed',
      stage: 'prepare',
      ratio: 0,
      problem: isTailVideoFile(file) ? null : 'NOT_VIDEO'
    }));
    if (!fresh.length) return;
    setItems(list => [...list.filter(item => item.state !== 'done'), ...fresh]);
    queue.current.push(...fresh.filter(item => item.state === 'waiting'));
    void drain();
  };

  const retry = (item: Item) => {
    update(item.key, { state: 'waiting', problem: null });
    queue.current.push(item);
    void drain();
  };

  const cancel = (item: Item) => {
    if (item.state === 'running') controller.current?.abort();
    queue.current = queue.current.filter(entry => entry.key !== item.key);
    void abortTailUpload(item.job);
    setItems(list => list.filter(entry => entry.key !== item.key));
  };

  const onDrop = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    setDragging(false);
    enqueue(Array.from(event.dataTransfer.files));
  };

  return (
    <Card
      className="admin-card admin-tail-drop"
      aria-labelledby={headingId}
      data-dragging={dragging || undefined}
      onDragOver={event => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
        setDragging(true);
      }}
      onDragLeave={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={onDrop}
    >
      <div className="admin-card-heading">
        <h3 id={headingId}>{t('adminTailTitle')}</h3>
        <FileTrigger
          allowsMultiple
          acceptedFileTypes={['video/*']}
          onSelect={files => enqueue(files)}
        >
          <Button color="primary">{t('adminTailAdd')}</Button>
        </FileTrigger>
      </div>
      {items.length > 0 && (
        <ul className="admin-tail-uploads" aria-live="polite">
          {items.map(item => (
            <li key={item.key}>
              <div className="admin-tail-upload-row">
                <strong>{item.job.file.name}</strong>
                <span className="numeric">
                  {item.state === 'failed' && item.problem
                    ? t(PROBLEM_KEY[item.problem])
                    : item.state === 'done'
                      ? t('adminTailDone')
                      : item.state === 'waiting'
                        ? t('adminTailWaiting')
                        : item.stage === 'check'
                          ? t('adminTailStageCheck')
                          : t(
                              item.stage === 'prepare'
                                ? 'adminTailStagePrepare'
                                : 'adminTailStageUpload',
                              {
                                percent: Math.floor(item.ratio * 100)
                              }
                            )}
                </span>
                {item.state === 'failed' && item.problem !== 'NOT_VIDEO' && (
                  <Button size="sm" color="neutral" variant="outline" onClick={() => retry(item)}>
                    {t('adminTailRetry')}
                  </Button>
                )}
                {item.state !== 'done' && (
                  <Button size="sm" color="neutral" variant="ghost" onClick={() => cancel(item)}>
                    {t('adminTailCancel')}
                  </Button>
                )}
              </div>
              {(item.state === 'running' || item.state === 'waiting') && (
                <Progress
                  size="sm"
                  value={item.state === 'waiting' ? 0 : stageValue(item.stage, item.ratio)}
                  label={item.job.file.name}
                />
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** One bar for the three stages: preparing is the long one on a slow computer. */
const stageValue = (stage: TailUploadStage, ratio: number) =>
  (stage === 'prepare'
    ? ratio * 0.6
    : stage === 'upload'
      ? 0.6 + ratio * 0.37
      : 0.97 + ratio * 0.03) * 100;

function TailVideoList({
  videos,
  problem,
  onChanged
}: {
  videos: TailPoolVideo[] | null;
  problem: boolean;
  onChanged: () => Promise<void>;
}) {
  const { t, language } = useI18n();
  const headingId = useId();
  const [confirm, setConfirm] = useState<TailPoolVideo | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const locale = language === 'uk' ? 'uk-UA' : 'en-US';
  const retire = async (video: TailPoolVideo) => {
    setBusy(true);
    setFailed(false);
    try {
      await tailPool.retire(video.id);
      setConfirm(null);
      await onChanged();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="admin-card" aria-labelledby={headingId}>
      <div className="admin-card-heading">
        <h3 id={headingId}>{t('adminTailListTitle')}</h3>
        {videos && <Badge color="neutral">{videos.length}</Badge>}
      </div>
      {(problem || failed) && (
        <Alert color="error" live="alert">
          {t(failed ? 'adminTailActionError' : 'adminTailLoadError')}
        </Alert>
      )}
      {videos && !videos.length && (
        <EmptyState className="admin-empty" size="sm" title={t('adminTailEmpty')} />
      )}
      {videos && videos.length > 0 && (
        <ul className="admin-pool-grid admin-tail-grid">
          {videos.map(video => (
            <li key={video.id}>
              <div className="admin-pool-thumb admin-tail-thumb">
                {video.poster ? (
                  <FadeImage src={video.poster} alt="" />
                ) : (
                  <Film aria-hidden="true" />
                )}
                <span className="admin-tail-duration numeric">
                  {formatDuration(video.durationSeconds)}
                </span>
              </div>
              <div className="admin-pool-meta">
                <strong title={video.name ?? undefined}>
                  {video.name ?? video.id.slice(0, 8)}
                </strong>
                <span className="numeric">
                  {[
                    video.width && video.height ? `${video.width}×${video.height}` : null,
                    formatStorage(video.sizeBytes, language)
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
                <span className="numeric">
                  {new Date(video.addedAt).toLocaleDateString(locale)} ·{' '}
                  {t('adminTailIssued', { count: video.issuedCount })}
                </span>
              </div>
              <Button size="sm" color="neutral" variant="ghost" onClick={() => setConfirm(video)}>
                {t('adminTailRetire')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {confirm && (
        <ConfirmDialog
          title={t('adminTailRetireTitle')}
          body={t('adminTailRetireBody', { name: confirm.name ?? confirm.id.slice(0, 8) })}
          confirmLabel={t('adminTailRetire')}
          cancelLabel={t('adminTailCancel')}
          tone="destructive"
          busy={busy}
          onCancel={() => setConfirm(null)}
          onConfirm={() => void retire(confirm)}
        />
      )}
    </Card>
  );
}
