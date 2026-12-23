import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import type {
  LandingEditState,
  LandingHighlight,
  LandingLink,
  LandingProjectView,
  LandingReplace
} from '@video-compressor/shared';
import {
  changeLink,
  changedPages,
  changeMedia,
  changeMediaAt,
  editBlock,
  findMatches,
  landingChanged,
  linkHref,
  onPage,
  replaceEverywhere,
  resetLanding,
  resetMedia,
  resetPage,
  sameMedia,
  sourceLanguage
} from '@video-compressor/shared';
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
import { linkTarget } from './links';
import type { Review } from './matches';
import { MeasureFrame } from './MeasureFrame';
import { failureKey } from './messages';
import { PagePath, PagesPanel } from './PagesPanel';
import { Preview, type Device } from './Preview';
import { ReviewDialog } from './ReviewDialog';
import { SidePanel } from './SidePanel';
import { TopBar } from './TopBar';
import { useExport } from './useExport';
import { useLandingAi } from './useLandingAi';
import { useLeaveGuard } from './useLeaveGuard';
import { usePages } from './usePages';
import type { StageControl } from './usePreview';
import { useProject } from './useProject';

/** The page draws itself first; its unseen twin waits for that. */
const MEASURE_AFTER_MS = 600;
/** A page that did not answer is measured again, but not for ever. */
const MEASURE_TRIES = 3;
const ALL: readonly LandingHighlight[] = ['person', 'product', 'price', 'own'];

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  // A slider or a tick is an input too, but nothing is typed in it.
  Boolean(
    target.closest(
      'input:not([type="range"], [type="checkbox"], [type="radio"]), textarea, [contenteditable="true"], [role="dialog"]'
    )
  );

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

  /** Where the local app serves the landing now; the stage follows once nothing is typed in it. */
  const [served, setServed] = useState(view.previewUrl);
  const project = useProject(
    view,
    code => {
      reportSaveFailure(code, flow);
      // A conflict and a lost connection have a place of their own on the stage.
      if (connected && code !== 'REVISION_CONFLICT') fail(code, 'landingEditorNotSaved');
    },
    setServed
  );
  const { state, boxes, files, change, current, addBoxes, addFile, settle, undo, redo, flush } =
    project;

  const [chosen, setChosen] = useState(() => sourceLanguage(view.state));
  const languages = landingLanguages(state);
  const language = languages.includes(chosen) ? chosen : languages[0]!;
  const [device, setDevice] = useState<Device>('desktop');
  const [outline, setOutline] = useState(true);
  const [shown, setShown] = useState<ReadonlySet<LandingHighlight>>(() => new Set(ALL));
  const [query, setQuery] = useState('');
  const sought = useDeferredValue(query);
  const [previewUrl, setPreviewUrl] = useState(view.previewUrl);
  const [busyMedia, setBusyMedia] = useState<ReadonlySet<string>>(new Set());
  const [exportOpen, setExportOpen] = useState(false);
  const stage = useRef<StageControl>(null);
  const [editing, setEditing] = useState(false);
  const [reloads, setReloads] = useState(0);
  const finishTyping = useCallback(async () => stage.current?.finish(), []);
  const pages = usePages(view.pages[0]?.path ?? '', finishTyping);
  const { page } = pages;
  const [review, setReview] = useState<Review | null>(null);
  const [resetting, setResetting] = useState(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  useEffect(() => {
    if (!editing) setPreviewUrl(served);
  }, [editing, served]);
  const reopen = () =>
    void openRecent(view.id).then(
      next => {
        if (!live.current) return;
        setServed(next.previewUrl);
        setReloads(count => count + 1);
      },
      error => live.current && fail(error, 'landingEditorOpenFailed')
    );

  // A translation opens by itself unless the person went to another language, or types in this one.
  const looking = useRef(language);
  const lookedAt = useRef<string | null>(null);
  looking.current = language;
  const ai = useLandingAi(
    project,
    flow,
    made => {
      if (lookedAt.current === looking.current && !stage.current?.editing()) setChosen(made);
    },
    say
  );
  const { run } = ai;
  useEffect(() => {
    if (run?.action === 'translate' && run.done === 0) lookedAt.current = looking.current;
  }, [run]);

  /** What is being typed goes to the disk with the rest. */
  const saveAll = useCallback(async () => {
    await stage.current?.finish();
    return flush();
  }, [flush]);
  const exporting = useExport(view.id, flow, saveAll, current, error =>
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
        setServed(next.previewUrl);
        void flush();
      },
      error => live.current && fail(error, 'landingEditorOpenFailed')
    );
  }, [connected, fail, flush, view.id]);

  /** Files on their way, by the picture they go to; `from`: the landing as it was then. */
  const uploads = useRef(new Map<string, { from: LandingEditState }>());
  /**
   * Work under way would end after Undo or Redo and take the steps ahead away, so it is stopped.
   * True when that was all there was to take back.
   */
  const stopWork = (): boolean => {
    const from = [...uploads.current.values()].map(upload => upload.from);
    if (uploads.current.size) {
      uploads.current.clear();
      setBusyMedia(new Set());
      push?.({ tone: 'info', text: t('landingEditorReplaceStopped') });
    }
    const began = ai.stop();
    if (began) {
      from.push(began);
      push?.({ tone: 'info', text: t('landingEditorAiStopped') });
    }
    return from.includes(current());
  };
  const takeBack = () => {
    if (!stopWork()) undo();
  };
  const putBack = () => {
    if (!project.canRedo) return;
    stopWork();
    redo();
  };
  const steps = useRef({ takeBack, putBack });
  steps.current = { takeBack, putBack };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || isTyping(event.target)) return;
      if (document.querySelector('[role="dialog"]')) return;
      const key = event.key.toLowerCase();
      const again = (key === 'z' && event.shiftKey) || (key === 'y' && event.ctrlKey);
      if (!again && key !== 'z') return;
      event.preventDefault();
      if (again) steps.current.putBack();
      else steps.current.takeBack();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const blocks = useMemo(
    () => view.blocks.filter(block => block.page === page),
    [view.blocks, page]
  );
  const media = useMemo(() => view.media.filter(item => onPage(item, page)), [view.media, page]);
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
  const tried = useRef(new Map<string, number>());
  const measureTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(measureTimer.current), [page]);
  const measure = () => {
    const missing = media.some(
      item => !item.sprite && item.kind !== 'background' && !boxes[item.id]
    );
    if (!missing || (tried.current.get(page) ?? 0) >= MEASURE_TRIES) return;
    window.clearTimeout(measureTimer.current);
    measureTimer.current = window.setTimeout(() => setMeasuring(page), MEASURE_AFTER_MS);
  };

  const replace = async (mediaId: string, file: File) => {
    if (uploads.current.has(mediaId)) return;
    const attempt = editorAttempt('media', flow);
    const mine = { from: current() };
    uploads.current.set(mediaId, mine);
    const wanted = () => uploads.current.get(mediaId) === mine;
    setBusyMedia(before => new Set(before).add(mediaId));
    try {
      const saved = await uploadMedia(view.id, mediaId, file);
      if (!wanted()) return attempt.canceled();
      attempt.done(1);
      // Left meanwhile, the file still takes its place: the saver writes it.
      addFile(saved);
      const step = `file:${crypto.randomUUID()}`;
      change(before => changeMedia(before, mediaId, { file: saved.file }), step);
      const others = sameMedia(view.media, mediaId).filter(
        one => current().media[one.id]?.file !== saved.file
      );
      if (live.current && others.length)
        setReview({
          title: t('landingEditorSameFiles', { count: others.length }),
          rows: others.map(one => ({ id: one.id, page: one.page, count: 1 })),
          apply: leaveOut => {
            const ids = others.map(one => one.id).filter(id => !leaveOut.has(id));
            // One step with the first of them.
            change(before => changeMediaAt(before, ids, { file: saved.file }), step);
          }
        });
    } catch (error) {
      if (!wanted()) return attempt.canceled();
      attempt.failed(error);
      // The same code as for a landing, but it is this file that is too large.
      if (live.current && errorCode(error) === 'LANDING_TOO_LARGE')
        say(t('landingEditorFileTooLarge'));
      else if (live.current) fail(error, 'landingEditorMediaFailed');
    } finally {
      if (wanted()) {
        uploads.current.delete(mediaId);
        setBusyMedia(before => {
          const next = new Set(before);
          next.delete(mediaId);
          return next;
        });
      }
    }
  };

  const goAway = () => {
    // An answer or a file on its way is still to be written.
    if (!exporting.running && !working()) void closeProject(view.id).catch(() => {});
    onLeave();
  };
  const working = () => ai.working() || uploads.current.size > 0;
  const guard = useLeaveGuard({
    unfinished: () => working() || project.dirty() || Boolean(stage.current?.editing()),
    finish: async () => {
      const saved = (await saveAll()) || !project.dirty();
      return working() ? 'working' : saved ? null : 'unsaved';
    }
  });

  const changed = useMemo(() => changedPages(state, view), [state, view]);
  const touched = useMemo(() => landingChanged(state, view), [state, view]);
  const openLink = (link: LandingLink) => {
    const { to } = linkTarget(current(), view.pages, link);
    if (to !== null) pages.open(to);
  };
  /** Looks the places over with the person first, unless there is only one. */
  const replaceAll = (
    wanted: LandingReplace,
    apply: (leaveOut: ReadonlySet<string>) => void,
    only?: () => void
  ) => {
    const rows = findMatches(current(), view, wanted);
    if (rows.length <= 1) return apply(new Set());
    setReview({
      title: t('landingEditorReplaceAll'),
      rows,
      apply,
      ...(only ? { only } : {})
    });
  };
  const setAddress = (link: LandingLink, href: string | null) => {
    const here = () => change(before => changeLink(before, link, href));
    if (href === null) return here();
    const wanted: LandingReplace = { kind: 'link', from: linkHref(current(), link), to: href };
    replaceAll(
      wanted,
      leaveOut => change(before => replaceEverywhere(before, view, wanted, leaveOut)),
      here
    );
  };

  // One text is the title at most: whatever else the page has, a script writes it.
  const empty = !media.length && blocks.filter(block => !block.attribute).length <= 1;

  return (
    <div className="landing-editor">
      <TopBar
        project={project}
        ai={ai}
        language={language}
        onLanguage={setChosen}
        device={device}
        onDevice={setDevice}
        outline={outline}
        onOutline={() => setOutline(before => !before)}
        canUndo={project.canUndo || ai.run !== null || busyMedia.size > 0}
        onUndo={takeBack}
        onRedo={putBack}
        onResetAll={touched ? () => setResetting(true) : null}
        exporting={exporting.progress}
        onExport={() => setExportOpen(true)}
        onLeave={() => guard.leave(goAway)}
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
      {empty && (
        <Alert
          color="warning"
          className="landing-editor-alert"
          title={t('landingEditorEmptyPage')}
        />
      )}
      <div className="landing-editor-work" data-pages={view.pages.length > 1 || undefined}>
        {view.pages.length > 1 && (
          <PagesPanel
            project={view.id}
            pages={view.pages}
            page={page}
            changed={changed}
            onOpen={path => pages.open(path)}
            onReset={path => change(before => resetPage(before, view, path))}
          />
        )}
        <div className="landing-editor-center">
          {view.pages.length > 1 && (
            <PagePath
              site={view}
              page={page}
              onOpen={path => pages.open(path)}
              onBack={pages.back}
            />
          )}
          <div className="landing-editor-stages">
            {pages.kept.map(path => (
              <Preview
                key={`${path} ${previewUrl} ${reloads}`}
                active={path === page}
                control={path === page ? stage : null}
                content={content}
                site={view}
                media={media}
                page={path}
                device={device}
                mode={mode}
                busyMedia={busyMedia}
                target={path === page ? pages.target : null}
                onTarget={pages.reached}
                onReady={measure}
                onReopen={reopen}
                onEditing={setEditing}
                onEdit={(blockId, text, typedIn, group) => {
                  const block = view.blocks.find(one => one.id === blockId && one.page === path);
                  if (block) change(before => editBlock(before, block, typedIn, text), group);
                }}
                onReplace={(item, file) => void replace(item.id, file)}
                onDropRefused={() => say(t('landingEditorMediaType'))}
                onOpenLink={openLink}
                onAddress={setAddress}
                actions={{
                  download: item =>
                    void downloadMedia(view.id, item.id, current().media[item.id]?.file).catch(
                      error => fail(error, 'landingEditorDownloadFailed')
                    ),
                  reset: item => change(before => resetMedia(before, item.id)),
                  scale: (item, scale, move) =>
                    change(
                      before => changeMedia(before, item.id, { scale }),
                      `scale:${item.id}:${move}`
                    ),
                  settle
                }}
              >
                {measuring === path && path === page && (
                  <MeasureFrame
                    previewUrl={previewUrl}
                    page={path}
                    media={media}
                    onMeasured={found => {
                      setMeasuring(null);
                      const tries = (tried.current.get(path) ?? 0) + 1;
                      tried.current.set(path, found ? MEASURE_TRIES : tries);
                      if (found) addBoxes(found);
                      else measure();
                    }}
                  />
                )}
              </Preview>
            ))}
          </div>
        </div>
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
          onPlace={(id, at) => {
            setOutline(true);
            const shared = view.media.find(one => one.id === id);
            pages.open(shared && onPage(shared, page) ? page : at, id);
          }}
          onReplaceAll={replaceAll}
        />
      </div>
      <ExportDialog
        open={exportOpen}
        onClose={() => setExportOpen(false)}
        name={view.name}
        languages={languages}
        media={view.media}
        exporting={exporting}
        state={state}
        onReveal={code =>
          void revealExport(view.id, code).catch(error => fail(error, 'landingEditorRevealFailed'))
        }
      />
      {review && (
        <ReviewDialog review={review} pages={view.pages} onClose={() => setReview(null)} />
      )}
      <ConfirmDialog
        open={resetting}
        title={t('landingEditorResetAllTitle')}
        body={t('landingEditorResetAllBody')}
        confirmLabel={t('landingEditorResetAll')}
        cancelLabel={t('cancel')}
        initialFocus="cancel"
        onCancel={() => setResetting(false)}
        onConfirm={() => {
          setResetting(false);
          change(resetLanding);
        }}
      />
      <ConfirmDialog
        open={guard.asking !== null}
        title={t(
          guard.asking?.why === 'working' ? 'landingEditorWorkingTitle' : 'landingEditorLeaveTitle'
        )}
        body={t(
          guard.asking?.why === 'working' ? 'landingEditorWorkingBody' : 'landingEditorLeaveBody'
        )}
        confirmLabel={t('landingEditorLeaveAnyway')}
        cancelLabel={t('landingEditorStay')}
        initialFocus="cancel"
        onCancel={guard.stay}
        onConfirm={() => guard.asking?.go()}
      />
    </div>
  );
}
