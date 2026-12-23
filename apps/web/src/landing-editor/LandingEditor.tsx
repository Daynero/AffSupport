import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import type { LandingHighlight, LandingProjectView } from '@video-compressor/shared';
import { changeMedia, editBlock, resetMedia, sourceLanguage } from '@video-compressor/shared';
import { useOptionalToasts } from '../components/toast';
import { ReconnectAction } from '../components/ReconnectAction';
import { Alert, Button, ConfirmDialog } from '../components/ui/index';
import type { TranslationKey } from '../i18n';
import {
  closeProject,
  downloadMedia,
  errorCode,
  openRecent,
  revealExport,
  uploadMedia
} from './api';
import { editorAttempt, reportSaveFailure } from './diagnostics';
import { ExportDialog } from './ExportDialog';
import type { FrameContent } from './frame';
import { landingLanguages, useWords } from './language';
import { MeasureFrame } from './MeasureFrame';
import { failureKey } from './messages';
import { Preview, type Device } from './Preview';
import { SidePanel } from './SidePanel';
import { TopBar } from './TopBar';
import { useExport } from './useExport';
import { useLandingAi } from './useLandingAi';
import { useProject } from './useProject';

/** The page draws itself first; its unseen twin waits for that. */
const MEASURE_AFTER_MS = 600;
const ALL: readonly LandingHighlight[] = ['person', 'product', 'price', 'own'];

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  Boolean(target.closest('input, textarea, [contenteditable="true"], [role="dialog"]'));

/** One opened landing: the bar, the landing itself and the panel of replacements (097). */
export function LandingEditor({
  view,
  flow,
  connected,
  onLeave,
  onReload
}: {
  view: LandingProjectView;
  /** Ties every step of this visit together in diagnostics. */
  flow: string;
  connected: boolean;
  onLeave: () => void;
  /** Reads the project again, as it is on the disk. */
  onReload: () => void;
}) {
  const { t } = useWords();
  const toasts = useOptionalToasts();
  const push = toasts?.push;
  const say = useCallback((text: string) => void push?.({ tone: 'error', text }), [push]);
  const fail = useCallback(
    (error: unknown, fallback: TranslationKey) => say(t(failureKey(error, fallback))),
    [say, t]
  );

  const project = useProject(view, code => {
    reportSaveFailure(code, flow);
    // A conflict and a lost connection have a place of their own on the stage.
    if (connected && code !== 'REVISION_CONFLICT') fail(code, 'landingEditorNotSaved');
  });
  const { state, boxes, files, change, current, addBoxes, addFile, settle, undo, redo, flush } =
    project;

  const [chosen, setChosen] = useState(() => sourceLanguage(view.state));
  const languages = landingLanguages(state);
  const language = languages.includes(chosen) ? chosen : languages[0]!;
  const [page, setPage] = useState(view.pages[0] ?? '');
  const [device, setDevice] = useState<Device>('desktop');
  const [outline, setOutline] = useState(true);
  const [shown, setShown] = useState<ReadonlySet<LandingHighlight>>(() => new Set(ALL));
  const [query, setQuery] = useState('');
  const sought = useDeferredValue(query);
  const [previewUrl, setPreviewUrl] = useState(view.previewUrl);
  const [busyMedia, setBusyMedia] = useState<ReadonlySet<string>>(new Set());
  const [exportOpen, setExportOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  // A translation opens by itself unless the person went to another language meanwhile.
  const looking = useRef(language);
  const lookedAt = useRef<string | null>(null);
  looking.current = language;
  const ai = useLandingAi(
    project,
    flow,
    made => {
      if (lookedAt.current === looking.current) setChosen(made);
    },
    say
  );
  const { run } = ai;
  useEffect(() => {
    if (run?.action === 'translate' && run.done === 0) lookedAt.current = looking.current;
  }, [run]);

  const exporting = useExport(view.id, flow, flush, error =>
    fail(error, 'landingEditorExportFailed')
  );

  // The local app came back, maybe at another address: the same project is opened there again.
  const wasConnected = useRef(connected);
  useEffect(() => {
    const back = connected && !wasConnected.current;
    wasConnected.current = connected;
    if (!back) return;
    openRecent(view.id).then(
      next => {
        if (!live.current) return;
        setPreviewUrl(next.previewUrl);
        void flush();
      },
      error => live.current && fail(error, 'landingEditorOpenFailed')
    );
  }, [connected, fail, flush, view.id]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || isTyping(event.target)) return;
      if (document.querySelector('[role="dialog"]')) return;
      const key = event.key.toLowerCase();
      const again = (key === 'z' && event.shiftKey) || (key === 'y' && event.ctrlKey);
      if (!again && key !== 'z') return;
      event.preventDefault();
      if (again) redo();
      else undo();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo, redo]);

  const blocks = useMemo(
    () => view.blocks.filter(block => block.page === page),
    [view.blocks, page]
  );
  const media = useMemo(() => view.media.filter(item => item.page === page), [view.media, page]);
  const content = useMemo<FrameContent>(
    () => ({ state, blocks, boxes, files, language, query: sought, previewUrl }),
    [state, blocks, boxes, files, language, sought, previewUrl]
  );
  const mode = useMemo(
    () => ({
      outline,
      highlight: outline
        ? ALL.filter(key => shown.has(key)).flatMap((key): LandingHighlight[] =>
            key === 'price' ? ['price', 'oldPrice'] : [key]
          )
        : []
    }),
    [outline, shown]
  );

  // The original sizes, once for each page of the project.
  const [measuring, setMeasuring] = useState<string | null>(null);
  const tried = useRef(new Set<string>());
  const measureTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(measureTimer.current), [page]);
  const measure = () => {
    const missing = media.some(
      item => !item.sprite && item.kind !== 'background' && !boxes[item.id]
    );
    if (!missing || tried.current.has(page)) return;
    window.clearTimeout(measureTimer.current);
    measureTimer.current = window.setTimeout(() => {
      tried.current.add(page);
      setMeasuring(page);
    }, MEASURE_AFTER_MS);
  };

  const replace = async (mediaId: string, file: File) => {
    const attempt = editorAttempt('media', flow);
    setBusyMedia(before => new Set(before).add(mediaId));
    try {
      const saved = await uploadMedia(view.id, mediaId, file);
      attempt.done(1);
      if (!live.current) return;
      addFile(saved);
      change(before => changeMedia(before, mediaId, { file: saved.file }));
    } catch (error) {
      attempt.failed(error);
      // The same code as for a landing, but it is this file that is too large.
      if (live.current && errorCode(error) === 'LANDING_TOO_LARGE')
        say(t('landingEditorFileTooLarge'));
      else if (live.current) fail(error, 'landingEditorMediaFailed');
    } finally {
      if (live.current)
        setBusyMedia(before => {
          const next = new Set(before);
          next.delete(mediaId);
          return next;
        });
    }
  };

  const goAway = () => {
    if (!exporting.running) void closeProject(view.id).catch(() => {});
    onLeave();
  };
  const leave = async () => {
    if ((await flush()) || project.status === 'conflict') goAway();
    else setLeaving(true);
  };

  return (
    <div className="landing-editor">
      <TopBar
        project={project}
        ai={ai}
        language={language}
        onLanguage={setChosen}
        page={page}
        onPage={setPage}
        device={device}
        onDevice={setDevice}
        outline={outline}
        onOutline={() => setOutline(before => !before)}
        exporting={exporting.progress}
        onExport={() => setExportOpen(true)}
        onLeave={() => void leave()}
      />
      {project.status === 'conflict' ? (
        <Alert
          color="error"
          live="alert"
          className="landing-editor-alert"
          title={t('landingEditorConflict')}
          action={
            <Button size="sm" onClick={onReload}>
              {t('landingEditorReload')}
            </Button>
          }
        />
      ) : (
        !connected && (
          <Alert
            color="warning"
            className="landing-editor-alert"
            title={t('linkConnectSoty')}
            action={<ReconnectAction surface="landing_optimizer" size="sm" />}
          />
        )
      )}
      <div className="landing-editor-work">
        <Preview
          key={`${page} ${previewUrl}`}
          content={content}
          media={media}
          page={page}
          device={device}
          mode={mode}
          busyMedia={busyMedia}
          onReady={measure}
          onEdit={(blockId, text) => {
            const block = blocks.find(one => one.id === blockId);
            if (block) change(before => editBlock(before, block, language, text));
          }}
          onReplace={(item, file) => void replace(item.id, file)}
          onDropRefused={() => say(t('landingEditorMediaType'))}
          actions={{
            download: item =>
              void downloadMedia(view.id, item.id, current().media[item.id]?.file).catch(error =>
                fail(error, 'landingEditorDownloadFailed')
              ),
            reset: item => change(before => resetMedia(before, item.id)),
            scale: (item, scale, move) =>
              change(before => changeMedia(before, item.id, { scale }), `scale:${item.id}:${move}`),
            settle
          }}
        >
          {measuring === page && (
            <MeasureFrame
              previewUrl={previewUrl}
              page={page}
              onMeasured={found => {
                setMeasuring(null);
                if (found) addBoxes(found);
              }}
            />
          )}
        </Preview>
        <SidePanel
          project={project}
          ai={ai}
          language={language}
          shown={shown}
          onShow={key =>
            setShown(before => {
              const next = new Set(before);
              if (!next.delete(key)) next.add(key);
              return next;
            })
          }
          query={query}
          onQuery={setQuery}
        />
      </div>
      <ExportDialog
        open={exportOpen}
        onClose={() => setExportOpen(false)}
        name={view.name}
        languages={languages}
        media={view.media}
        exporting={exporting}
        onReveal={code =>
          void revealExport(view.id, code).catch(error => fail(error, 'landingEditorRevealFailed'))
        }
      />
      <ConfirmDialog
        open={leaving}
        title={t('landingEditorLeaveTitle')}
        body={t('landingEditorLeaveBody')}
        confirmLabel={t('landingEditorLeaveAnyway')}
        cancelLabel={t('landingEditorStay')}
        initialFocus="cancel"
        onCancel={() => setLeaving(false)}
        onConfirm={goAway}
      />
    </div>
  );
}
