import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react';
import type {
  LandingEditState,
  LandingFree,
  LandingFreeOn,
  LandingHighlight,
  LandingLink,
  LandingMedia,
  LandingProjectView,
  LandingReplace,
  LandingScroll,
  LandingTarget
} from '@video-compressor/shared';
import {
  addPlace,
  alignPlace,
  changeLink,
  changedPages,
  changeMedia,
  changeMediaAt,
  editBlock,
  findMatches,
  freeOn,
  freePlace,
  hasSize,
  homePlace,
  isGone,
  landingChanged,
  linkTarget,
  mediaNow,
  movePlace,
  onPage,
  removeMedia,
  replaceEverywhere,
  resetLanding,
  resetMedia,
  resetPage,
  sameMedia,
  sourceLanguage,
  pagesNow
} from '@video-compressor/shared';
import { useOptionalToasts } from '../components/toast';
import { ReconnectAction } from '../components/ReconnectAction';
import { Alert, Button, ConfirmDialog, Spinner } from '../components/ui/index';
import type { TranslationKey } from '../i18n';
import { windowOpen } from '../lib/layerHost';
import { repaint } from '../lib/repaint';
import { LANDING_TOOL, parseTeamRoute } from '../team/routes';
import {
  closeProject,
  openings,
  downloadMedia,
  errorCode,
  openRecent,
  revealExport,
  uploadMedia
} from './api';
import { pictureOnItsWay } from '../studio/landings';
import { editorAttempt, reportSaveFailure } from './diagnostics';
import { ExportDialog } from './ExportDialog';
import { frameLayout, isCarried, type FrameContent } from './frame';
import { landingLanguages, useWords } from './language';
import { historyKey } from './keys';
import type { Review } from './matches';
import { fits, isSameKind, kindNow, putBackMedia } from './media';
import { MeasureFrame } from './MeasureFrame';
import { failureKey } from './messages';
import { PagePath, PagesPanel } from './PagesPanel';
import { DEVICE_WIDTH, Preview, type Device } from './Preview';
import { RenewalAlert } from './RenewalAlert';
import { ReviewDialog } from './ReviewDialog';
import { SidePanel } from './SidePanel';
import { TopBar } from './TopBar';
import { useExport } from './useExport';
import { useLandingAi } from './useLandingAi';
import { useLeaveGuard } from './useLeaveGuard';
import { useRootMark } from '../lib/root-mark';
import { useMeasure } from './useMeasure';
import { useNarrow } from './useNarrow';
import { usePages } from './usePages';
import type { StageControl } from './usePreview';
import { useProject } from './useProject';
import { useSeat } from './useSeat';
import { useSheets } from './useSheets';

/** Kept in the browser once the note about other sites' scripts has been said. */
const SCRIPTS_NOTED = 'soty.landingEditor.scriptsNoted';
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
  teamId,
  view,
  flow,
  connected,
  update,
  renewal,
  onLeave,
  onReload
}: {
  /** The space whose tab this is. */
  teamId: string;
  view: LandingProjectView;
  /** Ties every step of this visit together in diagnostics. */
  flow: string;
  connected: boolean;
  /** Soty here has become too old for the editor: the way to a newer one. */
  update?: ReactNode;
  /** It works, but cannot move, add or remove a picture yet: the way to one that can. */
  renewal?: ReactNode;
  onLeave: () => void;
  /** Reads the project again, as it is on the disk. */
  onReload: () => void;
}) {
  const { t } = useWords();
  // An open landing is as high as the window: the sheet hears it from here.
  useRootMark('landingOpen');
  const toasts = useOptionalToasts();
  const push = toasts?.push;
  const dismiss = toasts?.dismiss;
  /** A language that failed and can be repeated stays in sight until it is, or is closed by hand. */
  const unrepeated = useRef(new Map<string, number>());
  const forgetFailure = useCallback(
    (language: string) => {
      const id = unrepeated.current.get(language);
      if (id !== undefined) dismiss?.(id);
      unrepeated.current.delete(language);
    },
    [dismiss]
  );
  const forgetFailures = useCallback(
    () => [...unrepeated.current.keys()].forEach(forgetFailure),
    [forgetFailure]
  );
  useEffect(() => forgetFailures, [forgetFailures]);
  const say = useCallback(
    (text: string, again?: () => void, language = '') => {
      if (!again) return void push?.({ tone: 'error', text });
      forgetFailure(language);
      const action = { label: t('landingEditorAgain'), run: again };
      const id = push?.({ tone: 'error', text, action, sticky: true });
      if (id !== undefined) unrepeated.current.set(language, id);
    },
    [forgetFailure, push, t]
  );
  const fail = useCallback(
    (error: unknown, fallback: TranslationKey) => say(t(failureKey(error, fallback))),
    [say, t]
  );

  /** Where the local app serves the landing now; the stage follows once nothing is typed in it. */
  const [served, setServed] = useState(view.previewUrl);
  // The preview runs the landing's own scripts only: said once, or the page looks broken.
  useEffect(() => {
    if (!push) return;
    try {
      if (localStorage.getItem(SCRIPTS_NOTED)) return;
      localStorage.setItem(SCRIPTS_NOTED, '1');
    } catch {
      return;
    }
    push({ tone: 'info', text: t('landingEditorScriptsOff'), sticky: true });
  }, [push, t]);
  // What the local app could not take in as it is: said once for a project that is opened.
  const told = useRef<string | null>(null);
  useEffect(() => {
    if (!push || told.current === view.id) return;
    told.current = view.id;
    if (view.renamed?.length) {
      const names = view.renamed.slice(0, 5).map(one => `${one.from} → ${one.to}`);
      const more = view.renamed.length - names.length;
      const list = `${names.join(', ')}${more > 0 ? ` (+${more})` : ''}`;
      push({ tone: 'info', text: t('landingEditorRenamed', { names: list }), sticky: true });
    }
    if (view.damaged)
      push({
        tone: 'error',
        text: t('landingEditorDamaged', { name: view.damaged }),
        sticky: true
      });
    if (view.partial) push({ tone: 'info', text: t('landingEditorPartial'), sticky: true });
    if (view.lost) push({ tone: 'info', text: t('landingEditorLost'), sticky: true });
  }, [push, t, view]);
  /** An older Soty that was updated under an open landing tells them when it is back. */
  const [spots, setSpots] = useState(view.spots);
  const project = useProject(view, code => reportSaveFailure(code, flow), setServed);
  const { state, boxes, files, change, current, addBoxes, addFile, settle, undo, redo, flush } =
    project;

  const [chosen, setChosen] = useState(() => sourceLanguage(view.state));
  const languages = landingLanguages(state);
  const language = languages.includes(chosen) ? chosen : languages[0]!;
  const narrow = useNarrow();
  const [picked, setDevice] = useState<Device | null>(null);
  const device = picked ?? (narrow ? 'phone' : 'desktop');
  /** Another tab saved this landing: it can only be read again. */
  const frozen = project.status === 'conflict';
  /** The page reset last, and the landing as that left it. */
  const [wiped, setWiped] = useState<{ page: string; left: LandingEditState } | null>(null);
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
  /** The last page that was painted: it stays in sight while the next one opens. */
  const [painted, setPainted] = useState(page);
  const sitePages = useMemo(
    () => pagesNow(state, view.pages, view.blocks, language),
    [state, view.pages, view.blocks, language]
  );
  /** Looked over one after another: a file may arrive while another list is open. */
  const [reviews, setReviews] = useState<readonly (Review & { id: string })[]>([]);
  const lookOver = useCallback(
    (review: Review) => setReviews(all => [...all, { ...review, id: crypto.randomUUID() }]),
    []
  );
  const [review] = reviews;
  const [resetting, setResetting] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [retrying, setRetrying] = useState(false);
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
        setSpots(next.spots);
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
    teamId,
    made => {
      if (lookedAt.current === looking.current && !stage.current?.editing()) setChosen(made);
    },
    say
  );
  const { run } = ai;
  const translating = run?.action === 'translate' ? run.subject : null;
  useEffect(() => {
    if (translating) forgetFailure(translating);
  }, [forgetFailure, translating]);
  useEffect(() => {
    if (run?.action === 'translate' && run.done === 0 && !run.stopping)
      lookedAt.current = looking.current;
  }, [run]);
  // Nothing more can be written after another tab saved, so nothing more is bought.
  const { stop: stopAi } = ai;
  useEffect(() => {
    if (!frozen) return;
    stopAi();
    forgetFailures();
  }, [forgetFailures, frozen, stopAi]);

  /** What is being typed goes to the disk with the rest. */
  const saveAll = useCallback(async () => {
    await stage.current?.finish();
    return flush();
  }, [flush]);
  const {
    measuring,
    measured,
    visit,
    settle: settleSizes
  } = useMeasure(view, boxes, current, addBoxes);
  const exporting = useExport({
    project: view.id,
    flow,
    flush: saveAll,
    settleSizes,
    current,
    onFailure: error => fail(error, 'landingEditorExportFailed'),
    onGuessed: count =>
      push?.({
        tone: 'warning',
        text: t('landingEditorNotMeasured', { count }),
        sticky: true
      })
  });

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
        setSpots(next.spots);
        void flush();
      },
      error => live.current && fail(error, 'landingEditorOpenFailed')
    );
  }, [connected, fail, flush, view.id]);

  /** Files on their way, by the picture they go to; `from`: the landing as it was then. */
  const uploads = useRef(new Map<string, { from: LandingEditState }>());
  /** What they were for is taken away or put back as it was: they must not come after that. */
  const dropUploads = (ids: Iterable<string>) => {
    for (const id of ids) uploads.current.delete(id);
    setBusyMedia(new Set(uploads.current.keys()));
  };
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
    const began = ai.stopForStep();
    if (began) {
      from.push(began);
      push?.({ tone: 'info', text: t('landingEditorAiStopped') });
    }
    return from.includes(current());
  };
  const takeBack = () => {
    if (!frozen && !stopWork()) undo();
  };
  const putBack = () => {
    if (frozen || !project.canRedo) return;
    stopWork();
    redo();
  };
  const steps = useRef({ takeBack, putBack });
  steps.current = { takeBack, putBack };
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const key = historyKey(event);
      // Under another tab of the space the landing stays open, and the keys are that tab's.
      if (!key || isTyping(event.target) || root.current?.closest('[hidden]')) return;
      if (windowOpen()) return;
      event.preventDefault();
      if (key === 'redo') steps.current.putBack();
      else steps.current.takeBack();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const blocks = useMemo(
    () => view.blocks.filter(block => block.page === page),
    [view.blocks, page]
  );
  const { added, places } = state;
  const siteMedia = useMemo(
    () => mediaNow(view.media, current()).filter(item => !isGone(current(), item.id)),
    // Of the whole state these two alone tell which media there are.
    [view.media, current, added, places]
  );
  const media = useMemo(() => siteMedia.filter(item => onPage(item, page)), [siteMedia, page]);
  const canLay = !renewal && spots !== undefined;
  const layout = useMemo(
    () => frameLayout(current(), view.media, canLay ? spots : [], page),
    [current, view.media, canLay, spots, page, added, places]
  );
  const content = useMemo<FrameContent>(
    () => ({ state, blocks, boxes, files, language, query: sought, previewUrl, layout }),
    [state, blocks, boxes, files, language, sought, previewUrl, layout]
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

  /** Asked for what the Soty here cannot do yet. */
  const [asking, setAsking] = useState(false);
  const renew = renewal ? () => setAsking(true) : null;
  const [selected, setSelected] = useState<Readonly<Record<string, string | null>>>({});
  const select = (path: string, id: string | null) =>
    setSelected(before => (before[path] === id ? before : { ...before, [path]: id }));

  /** The painted page is kept past the limit: it is what is in sight meanwhile. */
  const inFrames = pages.kept.includes(painted) ? pages.kept : [...pages.kept, painted];
  const [hands, setHands] = useState(false);
  const scrolled = useRef(new Map<string, LandingScroll>());
  const { shown: sheets, arrived } = useSheets({
    pages: inFrames,
    page,
    base: `${previewUrl} ${reloads}`,
    media: view.media,
    state,
    current,
    saved: project.status === 'saved' && !project.dirty(),
    held: editing || hands,
    flush
  });
  const { stages, seat } = useSeat();

  const move = (id: string, to: LandingTarget) => {
    const item = media.find(one => one.id === id);
    if (item && isCarried(item) && !frozen) change(before => movePlace(before, id, to));
  };
  const float = (id: string, free: LandingFree, on: LandingFreeOn) => {
    const item = media.find(one => one.id === id);
    if (item && isCarried(item) && !frozen) change(before => freePlace(before, id, free, on));
  };
  const add = async () => {
    if (frozen) return;
    if (renew) return renew();
    await stage.current?.finish();
    const seen = await stage.current?.middle();
    if (!live.current) return;
    // A page of one long block has nothing to stand by in the middle: it goes to the end then.
    const last = layout.spots.filter(({ sides }) => sides.includes('after')).at(-1);
    const to = seen ?? (last && { at: last.at, side: 'after' as const });
    if (!to) return void push?.({ tone: 'info', text: t('landingEditorNoPlace') });
    const { state: next, id } = addPlace(current(), page, to);
    if (!id) return void push?.({ tone: 'info', text: t('landingEditorAddedAll') });
    change(() => next);
    setOutline(true);
    select(page, id);
  };
  const remove = ({ id }: LandingMedia) => {
    if (renew) return renew();
    dropUploads([id]);
    const before = current();
    change(now => removeMedia(now, id));
    const after = current();
    // The button is gone with it, and the focus would fall out of the page.
    stage.current?.focus();
    push?.({
      tone: 'info',
      text: t('landingEditorRemoved'),
      action: {
        label: t('landingEditorUndo'),
        run: () => {
          // Nothing was done since: as if it had not been removed. Else it alone comes back.
          if (current() === after && !working()) undo();
          else change(now => putBackMedia(now, before, id));
        }
      }
    });
  };

  const replace = async (mediaId: string, file: File) => {
    // A file dropped on the window reaches even a stage that is shut.
    if (frozen || uploads.current.has(mediaId)) return;
    const attempt = editorAttempt('media', flow);
    const mine = { from: current() };
    uploads.current.set(mediaId, mine);
    const wanted = () => uploads.current.get(mediaId) === mine;
    setBusyMedia(before => new Set(before).add(mediaId));
    try {
      const saved = await uploadMedia(view.id, mediaId, file);
      if (!wanted() || isGone(current(), mediaId)) return attempt.canceled();
      attempt.done(1);
      // Left meanwhile, the file still takes its place: the saver writes it.
      addFile(saved);
      const step = `file:${crypto.randomUUID()}`;
      change(before => changeMedia(before, mediaId, { file: saved.file }), step);
      const others = sameMedia(view.media, mediaId, saved.kind, current()).filter(
        one => current().media[one.id]?.file !== saved.file
      );
      if (live.current && others.length)
        lookOver({
          title: t('landingEditorSameFiles', { count: others.length }),
          rows: others.map(one => ({
            id: one.id,
            page: one.page,
            replaced: Boolean(current().media[one.id]?.file)
          })),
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

  const download = (item: LandingMedia) =>
    void downloadMedia(view.id, item.id, current().media[item.id]?.file).catch(error =>
      fail(error, 'landingEditorDownloadFailed')
    );

  const working = () => ai.working() || uploads.current.size > 0;
  const close = () => {
    // An answer or a file on its way is still to be written.
    if (exporting.running || exporting.starting || working()) return;
    // Soty draws the card's picture from an open landing only: closed after it is taken.
    const shut = () => void closeProject(view.id).catch(() => {});
    const picture = pictureOnItsWay(view.id);
    if (!picture) return shut();
    // A landing asked for meanwhile may be this one: left open, Soty closes idle ones itself.
    const asked = openings();
    void picture.then(() => {
      if (openings() === asked) shut();
    });
  };
  /** The way out was taken here: its own move to the address is not asked about again. */
  const leaving = useRef(false);
  const goAway = () => {
    close();
    leaving.current = true;
    onLeave();
    leaving.current = false;
  };
  const guard = useLeaveGuard({
    // Another tab of the same space keeps the editor as it is: nothing is left. The Studio's
    // home, its start and its other projects take the landing off the screen.
    stays: path => {
      if (leaving.current) return true;
      const to = parseTeamRoute(path);
      if (to?.kind !== 'space' || to.spaceId !== teamId) return false;
      if (to.section !== 'studio') return true;
      return to.query.studioTool === LANDING_TOOL && to.query.studioProject === view.id;
    },
    left: close,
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
  /** Looks the places over with the person first, unless the only one is in front of them. */
  const replaceAll = (
    wanted: LandingReplace,
    apply: (leaveOut: ReadonlySet<string>, count: number) => void,
    { only, cost }: { only?: () => void; cost?: string | undefined } = {}
  ) => {
    const rows = findMatches(current(), view, wanted);
    const inSight = [null, language, sourceLanguage(current())];
    if (!rows.length || (rows.length === 1 && rows[0]!.page === page)) {
      if (rows.every(row => inSight.includes(row.language))) return apply(new Set(), rows.length);
    }
    lookOver({
      title: t('landingEditorReplaceAll'),
      rows,
      apply: leaveOut => apply(leaveOut, rows.length - leaveOut.size),
      ...(cost ? { cost } : {}),
      ...(only ? { only } : {})
    });
  };
  const setAddress = (link: LandingLink, href: string | null) => {
    const here = () => change(before => changeLink(before, link, href, view.pages));
    if (href === null) return here();
    const wanted: LandingReplace = { kind: 'link', link: link.id, to: href };
    replaceAll(
      wanted,
      leaveOut => change(before => replaceEverywhere(before, view, wanted, leaveOut)),
      { only: here }
    );
  };

  const notSaved = failureKey(project.failure ?? '', 'landingEditorNotSaved');
  // One text is the title at most: whatever else the page has, a script writes it.
  const empty = !media.length && blocks.filter(block => !block.attribute).length <= 1;

  /** With the kind of what stands there now: the export asks about the formats there are. */
  const exported = useMemo(
    () => siteMedia.map(item => ({ ...item, kind: kindNow(item, state.media[item.id], files) })),
    [siteMedia, state.media, files]
  );

  return (
    <div className="landing-editor" ref={root}>
      <TopBar
        project={project}
        ai={ai}
        language={language}
        onLanguage={setChosen}
        device={device}
        onDevice={next => repaint(() => setDevice(next))}
        outline={outline}
        onOutline={() => setOutline(before => !before)}
        onAdd={() => void add()}
        canUndo={project.canUndo || ai.stopsForStep || busyMedia.size > 0}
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
            <Button size="sm" onClick={() => setReloading(true)}>
              {t('landingEditorReload')}
            </Button>
          }
        />
      ) : !connected ? (
        <Alert
          color="warning"
          className="landing-editor-alert"
          title={t(update ? 'toolRunsInSotyUpdate' : 'linkConnectSoty')}
          action={update || <ReconnectAction surface="landing_optimizer" size="sm" />}
        />
      ) : (
        project.failure !== null && (
          <Alert
            color="error"
            live="alert"
            className="landing-editor-alert"
            title={t('landingEditorNotSaved')}
            action={
              <Button
                size="sm"
                loading={retrying}
                onClick={() => {
                  setRetrying(true);
                  void flush().finally(() => live.current && setRetrying(false));
                }}
              >
                {t('retry')}
              </Button>
            }
          >
            {notSaved !== 'landingEditorNotSaved' && t(notSaved)}
          </Alert>
        )
      )}
      {asking && renewal && connected && (
        <RenewalAlert action={renewal} onClose={() => setAsking(false)} />
      )}
      {empty && (
        <Alert
          color="warning"
          className="landing-editor-alert"
          title={t('landingEditorEmptyPage')}
        />
      )}
      <div
        className="landing-editor-work"
        data-pages={view.pages.length > 1 || undefined}
        inert={frozen}
      >
        {view.pages.length > 1 && (
          <PagesPanel
            project={view.id}
            pages={sitePages}
            page={page}
            changed={changed}
            onOpen={path => pages.open(path)}
            onReset={path => {
              dropUploads(
                mediaNow(view.media, current()).flatMap(m => (onPage(m, path) ? m.id : []))
              );
              change(before => resetPage(before, view, path));
              setWiped({ page: path, left: current() });
            }}
            undoable={wiped?.left === state ? wiped.page : null}
            onUndo={takeBack}
          />
        )}
        <div className="landing-editor-center">
          {view.pages.length > 1 && (
            <PagePath
              site={{ ...view, pages: sitePages }}
              state={state}
              page={page}
              onOpen={path => pages.open(path)}
              onBack={pages.back}
            />
          )}
          <div className="landing-editor-stages" ref={stages}>
            {/* In sight only while no page is painted: the styles decide that. */}
            <div className="landing-editor-waiting">
              <Spinner size="md" />
            </div>
            {sheets.map(({ page: path, turn, role, state: opened }) => (
              <Preview
                key={`${path} ${turn}`}
                active={path === page && role === 'live'}
                behind={path === painted && path !== page && role === 'live'}
                coming={role === 'coming'}
                leaving={role === 'leaving'}
                opened={opened}
                resume={
                  role === 'coming' && !editing && !hands
                    ? () => scrolled.current.get(path) ?? { y: 0 }
                    : null
                }
                selected={selected[path] ?? null}
                onSelect={id => select(path, id)}
                onHands={setHands}
                onScroll={to => scrolled.current.set(path, to)}
                onMove={move}
                onFree={float}
                onRenew={renew}
                control={path === page && role === 'live' ? stage : null}
                content={content}
                site={{ ...view, pages: sitePages }}
                media={media}
                page={path}
                device={device}
                mode={mode}
                busyMedia={busyMedia}
                covered={exportOpen || Boolean(review)}
                target={path === page && role === 'live' ? pages.target : null}
                onTarget={pages.reached}
                onReady={() => visit(path)}
                onShown={() => {
                  if (role !== 'coming') return setPainted(path);
                  seat();
                  arrived(turn);
                }}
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
                onBox={(id, box) => addBoxes({ [id]: [...(boxes[id] ?? []).filter(hasSize), box] })}
                actions={{
                  download,
                  reset: item => {
                    dropUploads([item.id]);
                    change(before => resetMedia(before, item.id));
                  },
                  align: (item, side) => {
                    if (renew) return renew();
                    const on = freeOn(DEVICE_WIDTH[device]);
                    // On this screen it goes back into the flow; on the others it is as it was.
                    change(before =>
                      alignPlace(on ? freePlace(before, item.id, null, on) : before, item.id, side)
                    );
                  },
                  home: item => (renew ? renew() : change(before => homePlace(before, item.id))),
                  remove,
                  scale: (item, scale, move) =>
                    change(
                      // An older Soty knows a hundred only as «no size».
                      before =>
                        changeMedia(before, item.id, {
                          scale: renewal && scale === 100 ? undefined : scale
                        }),
                      `scale:${item.id}:${move}`
                    ),
                  resetSize: item =>
                    change(
                      before => changeMedia(before, item.id, { scale: undefined }),
                      `size:${crypto.randomUUID()}`
                    ),
                  settle
                }}
              />
            ))}
            {measuring && (
              <div className="landing-editor-measuring">
                <MeasureFrame
                  key={`${measuring.turn} ${previewUrl}`}
                  previewUrl={previewUrl}
                  page={measuring.page}
                  media={view.media.filter(item => onPage(item, measuring.page))}
                  onMeasured={measured}
                />
              </div>
            )}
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
          busyMedia={busyMedia}
          onDownload={download}
          onReplacePicture={(item, file) => {
            if (!fits(item, file)) return say(t('landingEditorMediaType'));
            if (renew && !isSameKind(item, file)) return renew();
            void replace(item.id, file);
          }}
        />
      </div>
      <ExportDialog
        open={exportOpen}
        onClose={() => setExportOpen(false)}
        name={view.name}
        languages={languages}
        blocks={view.blocks}
        media={exported}
        exporting={exporting}
        state={state}
        onReveal={code =>
          void revealExport(view.id, code).catch(error => fail(error, 'landingEditorRevealFailed'))
        }
      />
      {review && (
        <ReviewDialog
          key={review.id}
          review={review}
          pages={sitePages}
          onClose={() => setReviews(all => all.filter(one => one !== review))}
        />
      )}
      <ConfirmDialog
        open={reloading}
        title={t('landingEditorReloadTitle')}
        body={t('landingEditorLeaveBody')}
        confirmLabel={t('landingEditorReload')}
        cancelLabel={t('cancel')}
        initialFocus="cancel"
        onCancel={() => setReloading(false)}
        onConfirm={() => {
          setReloading(false);
          onReload();
        }}
      />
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
          dropUploads([...uploads.current.keys()]);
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
