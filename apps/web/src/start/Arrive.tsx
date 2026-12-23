import { Suspense, useLayoutEffect, useRef, type ComponentType, type ReactNode } from 'react';
import { Skeleton } from '../components/ui/index';
import { useI18n } from '../i18n';
import { ChunkFailedActions, recoverableLazy } from '../lib/recoverable-lazy';

const ARRIVE = 300;

/**
 * What was fetched late fades into the place kept for it. Animated from here and not by a style
 * rule: the stages copy their picture when it leaves, and a copy would play the rule again.
 */
function Arrive({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (typeof box.current?.animate === 'function')
      box.current.animate([{ opacity: 0 }, { opacity: 1 }], ARRIVE);
  }, []);
  return (
    <div ref={box} className="home-arrive">
      {children}
    </div>
  );
}

function Lost({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  return (
    <div className="home-wait is-lost" role="alert">
      <p>{t('chunkFailedTitle')}</p>
      {children}
    </div>
  );
}

/**
 * A demo in a chunk of its own. Its shape stands in while it loads; code that did not come leaves
 * the same two ways out as everywhere: ask again, or reload the page.
 */
export function livePart<Props extends object>(
  load: () => Promise<{ default: ComponentType<Props> }>
) {
  const { Component } = recoverableLazy<{ default: ComponentType<Props> }, Props>(
    load,
    module => module.default,
    (_, retry) => (
      <Lost>
        <ChunkFailedActions onRetry={retry} />
      </Lost>
    )
  );
  return function LivePart(props: Props) {
    return (
      <Suspense fallback={<Skeleton className="home-wait" shape="block" count={6} />}>
        <Arrive>
          <Component {...props} />
        </Arrive>
      </Suspense>
    );
  };
}
