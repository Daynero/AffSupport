import { lazy, Suspense, useEffect, useLayoutEffect } from 'react';
import { followInApp, STANDALONE, useProtoNav, VARIANTS, type VariantId } from './model';
import { ProtoBar } from './shared/index';
import './nav-prototypes.lazy.css';

/**
 * Three navigations for the space, each one clickable from end to end on mock
 * data (owner, 2026-12-21). The working shell is not involved: this page has its
 * own router, its own screens and its own sheets, and exists only in a dev build.
 */
const SHELLS: Record<VariantId, ReturnType<typeof lazy>> = {
  a: lazy(() => import('./variants/ShellA')),
  b: lazy(() => import('./variants/ShellB')),
  c: lazy(() => import('./mock-c/MockShell'))
};

function Chooser() {
  const nav = useProtoNav();
  return (
    <main className="np-chooser">
      <h1 className="np-chooser-title">Навігація простору</h1>
      <ul className="np-chooser-list">
        {VARIANTS.map(variant => {
          const href = `/design/nav-${variant.id}/explorer`;
          return (
            <li key={variant.id}>
              <a
                className="np-chooser-card"
                href={href}
                onClick={event => followInApp(event, () => nav.toVariant(variant.id))}
              >
                <span className="np-chooser-letter">{variant.id.toUpperCase()}</span>
                <span className="np-chooser-name">{variant.name}</span>
              </a>
            </li>
          );
        })}
      </ul>
    </main>
  );
}

export default function NavPrototypesPage() {
  const nav = useProtoNav();
  // Said on `<html>` for the stylesheet, as `lib/root-mark.ts` does: `:has()` on the page itself
  // makes the browser work the whole page out again for every node that comes or goes.
  useLayoutEffect(() => {
    const { dataset } = document.documentElement;
    dataset.navPrototype = '';
    return () => {
      delete dataset.navPrototype;
    };
  }, []);
  const variant = nav.variant;

  useEffect(() => {
    const name = VARIANTS.find(item => item.id === variant)?.name;
    document.title = name ? `${name} — прототип навігації` : 'Прототипи навігації';
  }, [variant]);

  if (!variant) {
    return (
      <div className="np-root">
        <Chooser />
      </div>
    );
  }
  const Shell = SHELLS[variant];
  return (
    <div className="np-root" data-variant={variant}>
      <Suspense fallback={null}>
        <Shell />
      </Suspense>
      {!STANDALONE && <ProtoBar />}
    </div>
  );
}
