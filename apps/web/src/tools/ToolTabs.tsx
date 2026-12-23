import { useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import { useAgentStatus } from '../AgentContext';
import { useI18n } from '../i18n';
import { internalLink, navigateTo, prefersReducedMotion } from '../lib/navigation';
import { toolTabs } from '../lib/tool-registry';
import { slideTiming } from './pane-motion';

/**
 * The free tools side by side: one strip, one marker.
 *
 * Links, not a tab widget: every tool is a page with an address of its own, so
 * a middle click opens another tab and Back returns to the last tool. The
 * marker is one element that travels to the chosen name and takes its width.
 */
export function ToolTabs({ path }: { path: string }) {
  const { t } = useI18n();
  const { connection, capabilities } = useAgentStatus();
  // A connected app that cannot serve a tool has nothing behind that tab.
  const tabs = toolTabs.filter(
    tool =>
      tool.path === path ||
      !tool.capability ||
      connection !== 'connected' ||
      capabilities.includes(tool.capability)
  );
  // A tab that goes away moves the ones after it without resizing any of them.
  const names = tabs.map(tool => tool.path).join();
  const strip = useRef<HTMLElement>(null);
  const marker = useRef<HTMLSpanElement>(null);
  const placed = useRef<string | null>(null);

  useLayoutEffect(() => {
    const nav = strip.current;
    const pill = marker.current;
    if (!nav || !pill) return;
    const place = () => {
      const current = nav.querySelector<HTMLElement>('[aria-current="page"]');
      if (!current) return;
      pill.style.left = `${current.offsetLeft}px`;
      pill.style.width = `${current.offsetWidth}px`;
      return current;
    };
    const before = pill.getBoundingClientRect();
    const moved = placed.current !== null && placed.current !== path;
    placed.current = path;
    const current = place();
    if (current && typeof nav.scrollTo === 'function') {
      // On a phone the strip is wider than the screen: the chosen name is brought into it.
      const middle = current.offsetLeft - (nav.clientWidth - current.offsetWidth) / 2;
      nav.scrollTo({ left: middle, behavior: prefersReducedMotion() ? 'instant' : 'smooth' });
    }
    if (moved && before.width > 0 && typeof pill.animate === 'function') {
      for (const animation of pill.getAnimations()) animation.cancel();
      const after = pill.getBoundingClientRect();
      if (!prefersReducedMotion() && after.width > 0) {
        const shift = before.left - after.left;
        pill.animate(
          [
            { transform: `translateX(${shift}px) scaleX(${before.width / after.width})` },
            { transform: 'none' }
          ],
          {
            duration: slideTiming().duration,
            easing:
              getComputedStyle(document.documentElement).getPropertyValue('--ease-slide').trim() ||
              'ease-out'
          }
        );
      }
    }
    if (typeof ResizeObserver === 'undefined') return;
    // Fonts arriving, the language or the window changing move the names; the marker follows.
    const observer = new ResizeObserver(() => void place());
    observer.observe(nav);
    if (current) observer.observe(current);
    return () => observer.disconnect();
  }, [path, names]);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (!step || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    const links = [...event.currentTarget.querySelectorAll<HTMLAnchorElement>('a')];
    const at = links.indexOf(document.activeElement as HTMLAnchorElement);
    const next = links[at + step];
    if (at === -1 || !next) return;
    event.preventDefault();
    next.focus({ preventScroll: true });
    navigateTo(next.pathname);
  };

  return (
    <nav ref={strip} className="tool-tabs" aria-label={t('toolTabs')} onKeyDown={onKeyDown}>
      <span ref={marker} className="tool-tabs-marker" aria-hidden="true" />
      {tabs.map(tool => (
        <a
          key={tool.id}
          href={tool.path}
          data-tool={tool.id}
          aria-current={tool.path === path ? 'page' : undefined}
          onClick={event => internalLink(event, tool.path)}
        >
          <tool.icon />
          <span>{t(tool.labelKey)}</span>
        </a>
      ))}
    </nav>
  );
}
