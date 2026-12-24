import {
  createElement,
  lazy,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type ReactNode
} from 'react';
import { Button, Empty } from '../components/ui/index';
import { useI18n } from '../i18n';
import { HEAL_TIME_LIMIT_MS, healModuleGraph } from './healModuleCache';
import { reportChunkFailure } from './navigation-analytics';

/**
 * Imports a chunk by its address. A test puts its own in place: there is no global `import` to mock.
 *
 * The retry by address is made for the production build, where a chunk that failed never ran. In
 * `vite dev` the address is a source module (`/src/…?t=…`) and the retry loads a second copy of
 * it: a chunk that declares a React context would then read «must be used inside Provider».
 */
let importChunk = (url: string): Promise<unknown> => import(/* @vite-ignore */ url);
export const setChunkImporter = (next: typeof importChunk) => {
  importChunk = next;
};

/**
 * The same-origin address of the chunk a failed `import()` names — Chromium «Failed to fetch
 * dynamically imported module: <url>», Firefox «error loading dynamically imported module: <url>»;
 * null when it names none (Safari) or another origin.
 */
export function failedChunkUrl(error: unknown): string | null {
  const named = /dynamically imported module: (\S+)/u.exec(
    error instanceof Error ? error.message : String(error)
  )?.[1];
  if (!named) return null;
  try {
    const url = new URL(named, location.href);
    return url.origin === location.origin ? url.href : null;
  } catch {
    return null;
  }
}

/** The chunks that did not load on this page, by address. */
const broken = new Set<string>();

/**
 * Fetches those chunks again past the browser's cache: a bad copy it keeps (`healModuleCache.ts`)
 * outlives a plain reload, and the button would lead back to itself. When no address is known,
 * everything the page's own script names is fetched. Never fails, and never takes long.
 */
async function refetchBroken(): Promise<void> {
  const entry = document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.src;
  const starts = broken.size ? [...broken] : entry ? [entry] : [];
  await Promise.race([
    Promise.allSettled(starts.map(start => healModuleGraph(start))),
    new Promise(resolve => window.setTimeout(resolve, HEAL_TIME_LIMIT_MS))
  ]);
}

/**
 * A lazily loaded screen that can be loaded ahead of time and survives a
 * chunk that will not load (058, FR-007, FR-009).
 *
 * - `load` imports the chunk and `pick` takes the screen out of it — out of
 *   the same chunk imported again, too (a retry, below).
 * - `preload()` starts loading it; it returns nothing once the code is in, so
 *   a navigation that passes it as `prepare` happens synchronously when the
 *   screen is already loaded, and waits (up to the skeleton delay) when not.
 *   After a failure it does nothing.
 * - A screen whose code is already in when it mounts renders directly, with
 *   no Suspense at all; one that is not stays on `lazy` for its whole life —
 *   switching mid-life would remount it.
 * - A failed load does not leave an empty frame or a skeleton forever: the
 *   screen says it did not load and offers to try again or reload the page.
 *   The browser keeps a failed `import()` for the page's life, so «try again»
 *   imports the same chunk once more under a new address (`?retry=1`). When
 *   the error names no address, or the retry fails too (a chunk it imports
 *   failed, and that one stays failed), only the reload is offered. A chunk of
 *   several modules keeps each as one of its exports: the retry looks there too.
 *   (A poisoned cache mid-deploy is first handled by the one-shot reload in
 *   main.tsx; this is what is left when that is not enough.)
 */
export function recoverableLazy<Module, Props extends object>(
  load: () => Promise<Module>,
  pick: (module: Module) => ComponentType<Props>,
  /** What to draw when the chunk will not load, for a screen that is not a page body (a dialog);
   *  `retry` is null when only a reload can help. */
  renderFailed?: (props: Props, retry: (() => void) | null) => ReactNode
) {
  let loaded: ComponentType<Props> | null = null;
  let inflight: Promise<ComponentType<Props>> | null = null;
  // Once a load has failed: the chunk's address to retry, or null when only a reload helps.
  let failedAt: string | null | undefined;

  const fetchComponent = (retry?: boolean) => {
    if (loaded) return Promise.resolve(loaded);
    if (inflight) return inflight;
    const url = failedAt;
    if (url === null || (url && !retry)) return Promise.reject(new Error(url ?? 'chunk'));
    inflight = (
      url
        ? (importChunk(`${url}${url.includes('?') ? '&' : '?'}retry=1`) as Promise<Module>)
        : load()
    )
      .then(module => {
        const inside = Object.values(module as object).flatMap(
          part => (part && typeof part === 'object' && pick(part as Module)) || []
        );
        const component = pick(module) ?? (inside.length === 1 ? inside[0] : null);
        // React given nothing to draw takes the whole page down.
        if (!component) throw new Error('chunk');
        return component;
      })
      .then(
        component => (loaded = component),
        (error: unknown) => {
          inflight = null;
          const address = url ?? failedChunkUrl(error);
          if (address) broken.add(address);
          failedAt = url ? null : failedChunkUrl(error);
          throw error;
        }
      );
    return inflight;
  };

  const preload = (): Promise<unknown> | void => {
    if (loaded || failedAt !== undefined) return;
    return fetchComponent().catch(() => undefined);
  };

  // One lazy component per attempt, shared by every mount. A mount that suspends is thrown away
  // before it commits, so a lazy made per mount started over on each — forever, once it failed.
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  };
  const attempt = (retry: boolean) =>
    lazy(() =>
      fetchComponent(retry).then(
        component => ({ default: component }),
        () => {
          reportChunkFailure();
          const onRetry = failedAt
            ? () => {
                current = attempt(true);
                listeners.forEach(listener => listener());
              }
            : null;
          const Failed = (failedProps: Props) =>
            renderFailed ? renderFailed(failedProps, onRetry) : <ChunkFailed onRetry={onRetry} />;
          return { default: Failed as unknown as ComponentType<Props> };
        }
      )
    );
  let current = attempt(false);

  function Recoverable(props: Props) {
    const Lazy = useSyncExternalStore(subscribe, () => current);
    const [direct] = useState(() => loaded !== null);
    if (direct && loaded) return createElement(loaded, props);
    return createElement(Lazy, props);
  }

  return { Component: Recoverable, preload, isLoaded: () => loaded !== null };
}

/** The failed state's actions: try again, when it can help, and reload the page. */
export function ChunkFailedActions({ onRetry }: { onRetry: (() => void) | null }) {
  const { t } = useI18n();
  const [reloading, setReloading] = useState(false);
  // Closed, or tried again, while the files were coming: the person is at something else by now.
  // A layout effect, because one that is only hidden (a retry on its way) counts as gone too.
  const shown = useRef(false);
  useLayoutEffect(() => {
    shown.current = true;
    return () => void (shown.current = false);
  }, []);
  const reload = async () => {
    setReloading(true);
    await refetchBroken();
    if (!shown.current) return;
    window.location.reload();
    // Still here when the browser asked about unsaved work and the person stayed.
    setReloading(false);
  };
  return (
    <div className="chunk-failed-actions">
      {onRetry && (
        <Button color="primary" onClick={onRetry}>
          {t('tryAgain')}
        </Button>
      )}
      <Button
        color={onRetry ? undefined : 'primary'}
        variant={onRetry ? 'ghost' : undefined}
        loading={reloading}
        onClick={() => void reload()}
      >
        {t('reloadPage')}
      </Button>
    </div>
  );
}

function ChunkFailed({ onRetry }: { onRetry: (() => void) | null }) {
  const { t } = useI18n();
  return (
    <Empty
      title={t('chunkFailedTitle')}
      description={t('chunkFailedBody')}
      action={<ChunkFailedActions onRetry={onRetry} />}
    />
  );
}
