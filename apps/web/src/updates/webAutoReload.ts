/**
 * The page reloads itself once the app or the website has been updated (1.8.6).
 *
 * Two things ask for it: the local app comes back as another build (the person pressed update,
 * or it updated on its own), and the site serves another build than the one running here. In
 * both cases the reload waits until it costs nothing, and happens at most once per target in a
 * tab, so a stale edge or a poisoned cache cannot loop the page. No screen of its own.
 */
import { writeActiveWithin } from '../lib/fetch-activity';
import { studioWorking } from '../studio/activity';

export const RELOAD_TARGETS_KEY = 'soty.web-reload.v1';
export const WEB_CHECK_MS = 5 * 60_000;
export const RETRY_MS = 3_000;
export const FAILED_CONFIRM_MS = 60_000;
/** A reload nobody asked for waits for this long without a touch, unless the tab is hidden. */
export const IDLE_MS = 30_000;
/** A screen does not open under a hand that is moving: a press on its way would land on it. */
const STILL_MS = 1_200;
/** Longer than the gap between two chunks, shorter than the gap between two polls. */
const WRITE_QUIET_MS = 1_000;

const DIALOGS =
  '[role="dialog"],[role="alertdialog"],[role="menu"],[aria-modal="true"],dialog[open]';
/** A task or a launch open beside its list, and over all of it on a phone: it is being read. */
const PANELS = '.ui-side-panel';
/** Work this tab shows as running: queues, uploads, progress toasts, busy controls. */
const WORK = [
  '[aria-busy="true"]',
  '.team-process-panel',
  '.ui-toast [role="progressbar"]',
  '.ui-progress.is-flowing',
  '.ui-progress.is-indeterminate',
  '.is-uploading',
  '.team-background-chip'
].join();
/** The windows the update was asked from: they do not hold back the reload that was asked for. */
const UPDATE_SURFACES =
  '.native-update-dialog,.native-update-notice,.update-dialog,.local-app-modal';
const UNTYPED = /^(checkbox|radio|range|button|submit|reset|color|image|hidden)$/u;

export interface PageFacts {
  dialog: boolean;
  typed: boolean;
  dragging: boolean;
  working: boolean;
  /** Somebody's `beforeunload` guard objects: an unsaved draft, a creative still uploading. */
  leaveGuarded: boolean;
  hidden: boolean;
  idleMs: number;
}

export function isSafeToReload(page: PageFacts, requested: boolean): boolean {
  if (page.dialog || page.typed || page.dragging || page.working) return false;
  if (!requested && !page.hidden && page.idleMs < IDLE_MS) return false;
  // Last: asking the guards is the one question with an effect (autosave sends what it holds).
  return !page.leaveGuarded;
}

/** Asks every leave guard the page already has, without leaving. */
export function leaveGuarded(): boolean {
  const probe = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(probe);
  return probe.defaultPrevented;
}

/** The targets this tab has already reloaded for (or left); throws where nothing can be kept. */
function triedTargets(store: Storage): string[] {
  return JSON.parse(store.getItem(RELOAD_TARGETS_KEY) ?? '[]') as string[];
}

/**
 * Takes the targets this reload is for, or refuses: each was already tried in this tab. The
 * build being left is recorded too, so an edge still serving it can never pull the tab back.
 */
export function claimReload(targets: string[], leaving: string[], storage?: Storage): boolean {
  try {
    const store = storage ?? window.sessionStorage;
    const tried = triedTargets(store);
    if (!targets.some(target => !tried.includes(target))) return false;
    const next = [...new Set([...tried, ...leaving, ...targets])].slice(-20);
    store.setItem(RELOAD_TARGETS_KEY, JSON.stringify(next));
    return true;
  } catch {
    // Nowhere to remember the attempt: a reload could repeat forever, so there is none.
    return false;
  }
}

const ASSETS = 'script[type="module"][src],link[rel="modulepreload"][href],link[rel="stylesheet"]';

/** The built files a document loads; the first script among them names its build. */
function builtAssets(root: Document): { entry: string | null; all: string[] } {
  let entry: string | null = null;
  const all: string[] = [];
  for (const node of root.querySelectorAll(ASSETS)) {
    const href = node.getAttribute('src') ?? node.getAttribute('href') ?? '';
    const path = new URL(href, window.location.origin).pathname;
    if (!path.startsWith('/assets/')) continue;
    all.push(path);
    if (node.tagName === 'SCRIPT') entry ??= path;
  }
  return { entry, all };
}

async function servedPage(fetchImpl: typeof fetch, cache: RequestCache) {
  const response = await fetchImpl('/', { cache, credentials: 'same-origin' });
  if (!response.ok || !response.headers.get('content-type')?.includes('text/html')) return null;
  return builtAssets(new DOMParser().parseFromString(await response.text(), 'text/html'));
}

/**
 * Every file the new page names is really there. During a deploy the host can answer one that
 * has not reached its edge with the app's HTML; `reload` also puts the good copy in the cache.
 */
async function filesServed(fetchImpl: typeof fetch, paths: string[]): Promise<boolean> {
  const answers = await Promise.all(
    paths.map(async path => {
      const response = await fetchImpl(path, { cache: 'reload', credentials: 'same-origin' });
      const ok = response.ok && !response.headers.get('content-type')?.includes('text/html');
      if (ok) await response.arrayBuffer();
      return ok;
    })
  );
  return answers.every(Boolean);
}

let updateRequested = false;

/** The person pressed update: the reload that follows is theirs, not a background one. */
export function noteUpdateRequested(value = true): void {
  updateRequested = value;
}

/** The mounted watcher's answers: it alone hears the page's typing and dragging. */
let watching: Record<'busy' | 'holds' | 'acted', () => boolean> | null = null;

/** Whether a window opening by itself would interrupt the person right now (098). */
export function pageBusy(): boolean {
  return watching?.busy() ?? false;
}

/**
 * Whether the page holds anything a whole screen must not cover: a dialog, an open side panel,
 * typed text, work under way, an unsaved draft, or a hand on the mouse. A page nobody watches counts as held.
 */
export function pageHoldsWork(): boolean {
  return watching?.holds() ?? true;
}

/**
 * Whether the person has already pressed, typed or scrolled on this page. From then on they are
 * in the middle of something of their own, however long they pause: nothing opens over it by
 * itself. The browser's own memory covers what was pressed before anyone listened here.
 */
export function pageActedOn(): boolean {
  return Boolean(navigator.userActivation?.hasBeenActive) || (watching?.acted() ?? false);
}

export interface WebReloadOptions {
  fetchImpl?: typeof fetch;
  reload?: () => void;
}

export function watchForUpdates({
  fetchImpl = (...args) => fetch(...args),
  reload = () => window.location.reload()
}: WebReloadOptions = {}) {
  const running = builtAssets(document).entry;
  const typed = new Set<HTMLElement>();
  let firstAgent: string | null = null;
  let agentTarget: string | null = null;
  let webTarget: string | null = null;
  let touchedAt = Date.now();
  // Unlike `touchedAt`, not set by the page's arrival: a hand that never moved holds nothing.
  let movedAt = Number.NEGATIVE_INFINITY;
  let acted = false;
  let draggedAt = 0;
  let typedAt = Number.NEGATIVE_INFINITY;
  let pressed = false;
  let checkedAt = Date.now();
  let retryAt = 0;
  let confirming = false;
  let stopped = false;

  const shown = (selector: string, ignored: string | null) =>
    [...document.querySelectorAll(selector)].some(
      element =>
        !element.closest('[hidden]') &&
        element.checkVisibility?.() !== false &&
        !(ignored && element.closest(ignored))
    );

  const holdsText = (element: HTMLElement) => {
    if (!element.isConnected) {
      typed.delete(element);
      return false;
    }
    if (element === document.activeElement) return true;
    return Boolean('value' in element ? element.value : element.textContent?.trim());
  };

  const facts = (requested: boolean): PageFacts => {
    const ignored = requested ? UPDATE_SURFACES : null;
    return {
      dialog: shown(DIALOGS, ignored),
      typed: [...typed].some(holdsText),
      dragging: pressed || Date.now() - draggedAt < 1_500,
      working:
        writeActiveWithin(WRITE_QUIET_MS) ||
        studioWorking() ||
        shown(WORK, ignored) ||
        [...document.querySelectorAll<HTMLMediaElement>('video,audio')].some(
          media => !media.paused && !media.muted
        ),
      get leaveGuarded() {
        return leaveGuarded();
      },
      hidden: document.visibilityState === 'hidden',
      idleMs: Date.now() - touchedAt
    };
  };

  // Softer than a reload, which loses text: a filter filled an hour ago holds nothing back, the
  // field the person stands in does. An empty field that took the focus by itself does not.
  const busy = () => {
    const page = facts(false);
    if (page.dialog || page.dragging || page.working) return true;
    if (Date.now() - typedAt < IDLE_MS) return true;
    const field = document.activeElement;
    if (field instanceof HTMLInputElement)
      return !UNTYPED.test(field.type) && Boolean(field.value.trim());
    if (field instanceof HTMLTextAreaElement) return Boolean(field.value.trim());
    return (
      field instanceof HTMLElement &&
      field.isContentEditable === true &&
      Boolean(field.textContent?.trim())
    );
  };
  const holds = () => {
    const page = facts(false);
    if (page.hidden || Date.now() - movedAt < STILL_MS || shown(PANELS, null)) return true;
    return busy() || !isSafeToReload(page, true);
  };
  const mine = (watching = { busy, holds, acted: () => acted });

  const attempt = async () => {
    if (stopped || confirming || (!agentTarget && !webTarget) || Date.now() < retryAt) return;
    const requested = Boolean(agentTarget) && updateRequested;
    if (!isSafeToReload(facts(requested), requested)) return;
    confirming = true;
    try {
      const served = await servedPage(fetchImpl, 'reload');
      // A dev server has no built entry; a built page must be answered with a built page.
      if (!served || (running && !served.entry) || !(await filesServed(fetchImpl, served.all))) {
        retryAt = Date.now() + FAILED_CONFIRM_MS;
        return;
      }
      webTarget = running && served.entry !== running ? served.entry : null;
      // Things may have changed while the server was asked.
      if (stopped || !isSafeToReload(facts(requested), requested)) return;
      const targets = [
        ...(agentTarget ? [`agent:${agentTarget}`] : []),
        ...(webTarget ? [`web:${webTarget}`] : [])
      ];
      const claimed = claimReload(targets, running ? [`web:${running}`] : []);
      agentTarget = webTarget = null;
      noteUpdateRequested(false);
      if (claimed) reload();
    } catch {
      retryAt = Date.now() + FAILED_CONFIRM_MS;
    } finally {
      confirming = false;
    }
  };

  const check = async () => {
    if (stopped) return;
    checkedAt = Date.now();
    // A dev server names no build: there is only the local app to watch.
    if (!running) return attempt();
    try {
      const served = await servedPage(fetchImpl, 'no-store');
      if (!served?.entry) return;
      // A build already tried is not asked about again: nothing would come of confirming it.
      const old =
        served.entry === running ||
        triedTargets(window.sessionStorage).includes(`web:${served.entry}`);
      webTarget = old ? null : served.entry;
      await attempt();
    } catch {
      // Offline: the next round asks again.
    }
  };

  const listeners = new AbortController();
  const on = (type: string, listener: (event: Event) => void) =>
    window.addEventListener(type, listener, {
      capture: true,
      passive: true,
      signal: listeners.signal
    });
  const touched = () => {
    touchedAt = movedAt = Date.now();
  };
  for (const type of ['keydown', 'pointermove', 'wheel', 'touchstart']) on(type, touched);
  on('pointerdown', () => {
    pressed = true;
    touched();
  });
  for (const type of ['keydown', 'pointerdown', 'wheel', 'touchstart'])
    on(type, () => {
      acted = true;
    });
  for (const type of ['pointerup', 'pointercancel', 'blur'])
    on(type, event => {
      // A field losing focus passes through here too; only the window's own blur releases.
      if (type !== 'blur' || event.target === window) pressed = false;
    });
  for (const type of ['dragstart', 'dragenter', 'dragover'])
    on(type, () => {
      draggedAt = Date.now();
    });
  for (const type of ['dragend', 'drop'])
    on(type, () => {
      draggedAt = 0;
    });
  on('input', event => {
    const element = event.target;
    if (!(element instanceof HTMLElement)) return;
    if (element instanceof HTMLInputElement && UNTYPED.test(element.type)) return;
    // A picked option is a choice already made, not text someone is in the middle of.
    if (element instanceof HTMLSelectElement) return;
    typed.add(element);
    typedAt = Date.now();
  });
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.visibilityState === 'visible' && Date.now() - checkedAt > WEB_CHECK_MS / 10)
        void check();
      else void attempt();
    },
    { signal: listeners.signal }
  );
  const timer = window.setInterval(() => {
    if (Date.now() - checkedAt >= WEB_CHECK_MS) void check();
    else void attempt();
  }, RETRY_MS);

  return {
    /** The build of the local app that is answering now. */
    agent(build: string) {
      firstAgent ??= build;
      if (build === firstAgent) return;
      firstAgent = build;
      agentTarget = build;
      retryAt = 0;
      void attempt();
    },
    stop() {
      stopped = true;
      if (watching === mine) watching = null;
      listeners.abort();
      window.clearInterval(timer);
    }
  };
}
