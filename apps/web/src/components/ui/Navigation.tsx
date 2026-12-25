import {
  useLayoutEffect,
  useRef,
  useState,
  type AnchorHTMLAttributes,
  type MouseEvent,
  type ReactNode
} from 'react';
import { Breadcrumbs as HeroBreadcrumbs } from '@heroui/react/breadcrumbs';
import { Pagination as HeroPagination } from '@heroui/react/pagination';
import { Toolbar as HeroToolbar } from '@heroui/react/toolbar';
import { uiClasses, type UiSize } from './types';

/**
 * Navigation (021, T025).
 *
 * Tabs, Breadcrumb, Link and Pagination. The product has four tab strips
 * (workspace sections, settings tabs, task board filters, transcription modes),
 * each with its own active treatment; `docs/DESIGN-PRINCIPLES.md` asks for one,
 * with the active tab unmistakable and an icon beside each label where the
 * label alone is ambiguous.
 */

export interface TabItem<T extends string> {
  id: T;
  label: ReactNode;
  icon?: ReactNode;
  /** A count beside the label — "Tasks 12". */
  badge?: ReactNode;
  disabled?: boolean;
  /**
   * The address this tab *is*, when the sections of a screen are addresses
   * rather than states. Given one, the strip renders links: middle-click,
   * copy-link and Back keep working, and the current one is announced with
   * `aria-current` rather than merely coloured.
   */
  href?: string;
}

export interface TabsProps<T extends string> {
  value: T;
  items: ReadonlyArray<TabItem<T>>;
  onChange: (value: T) => void;
  label: string;
  /** `underline` for a section strip; `pill` for a filter row. */
  variant?: 'underline' | 'pill';
  size?: Extract<UiSize, 'sm' | 'md'>;
  className?: string;
  /** Wires `aria-controls`; the panel carries the matching id. */
  panelId?: (id: T) => string;
  /**
   * Called instead of `onChange` when a tab that is an address is followed, so
   * the caller can keep the navigation in the app for a plain click and let the
   * browser have a modified one.
   */
  onNavigate?: (event: MouseEvent<HTMLAnchorElement>, item: TabItem<T>) => void;
}

/**
 * A strip narrower than its tabs scrolls sideways, and the chosen tab has to be
 * on screen. Only the strip moves: `scrollIntoView` would move the page too.
 */
function revealTab(strip: HTMLElement, tab: HTMLElement, travel: boolean) {
  const start = tab.offsetLeft;
  const end = start + tab.offsetWidth;
  let left: number;
  if (start < strip.scrollLeft) left = start;
  else if (end > strip.scrollLeft + strip.clientWidth)
    left = Math.min(start, end - strip.clientWidth);
  else return;
  const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  strip.scrollTo?.({ left, behavior: travel && !still ? 'smooth' : 'instant' });
}

export function Tabs<T extends string>({
  value,
  items,
  onChange,
  label,
  variant = 'underline',
  size = 'md',
  className,
  panelId,
  onNavigate
}: TabsProps<T>) {
  const strip = useRef<HTMLElement | null>(null);
  const [measured, setMeasured] = useState(false);
  // The choice and the geometry the strip was last scrolled for.
  const revealed = useRef<{ value: T; at: string } | null>(null);
  /*
   * Where the chosen tab is, handed to the stylesheet (058): the indicator is
   * one layer that travels there. Measured after every render that could have
   * moved it and whenever the strip changes size — a font landing, a language
   * switch, a badge appearing. An engine that lays nothing out (tests) reports
   * no width, and the tab keeps its own mark.
   */
  useLayoutEffect(() => {
    const node = strip.current;
    if (!node) return;
    const place = () => {
      const tab = node.querySelector<HTMLElement>('.ui-tab.is-selected');
      if (!tab || tab.offsetWidth === 0) {
        node.classList.remove('has-indicator');
        return;
      }
      // The indicator is as wide as the strip's content was last time; left at that width it
      // is the content, and a strip made narrower then wider again would keep scrolling.
      node.style.removeProperty('--tabs-width');
      const width = node.scrollWidth;
      node.style.setProperty('--tabs-width', `${width}px`);
      node.style.setProperty('--tab-left', `${tab.offsetLeft}px`);
      node.style.setProperty('--tab-right', `${width - tab.offsetLeft - tab.offsetWidth}px`);
      node.classList.add('has-indicator');
      // Only when the choice or the room for it changed: any other render must
      // leave a strip the reader has scrolled by hand where it is.
      const at = `${node.clientWidth}:${tab.offsetLeft}:${tab.offsetWidth}`;
      const last = revealed.current;
      if (last?.value === value && last.at === at) return;
      revealed.current = { value, at };
      revealTab(node, tab, last !== null && last.value !== value);
    };
    place();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(place);
    observer.observe(node);
    node.querySelectorAll('.ui-tab').forEach(tab => observer.observe(tab));
    return () => observer.disconnect();
  });
  // The first placement is not a journey: the indicator only starts travelling
  // once it has been somewhere.
  useLayoutEffect(() => {
    if (typeof requestAnimationFrame !== 'function') return;
    const frame = requestAnimationFrame(() => setMeasured(true));
    return () => cancelAnimationFrame(frame);
  }, []);

  const enabled = () => items.filter(item => !item.disabled);
  const go = (index: number) => {
    const list = enabled();
    const next = list[((index % list.length) + list.length) % list.length];
    if (!next) return;
    onChange(next.id);
    // The strip is a roving tab stop: the chosen tab is the one Tab reaches,
    // so the arrows have to carry focus with them.
    requestAnimationFrame(() => document.getElementById(`tab-${next.id}`)?.focus());
  };

  /*
   * The same arrows on a strip of addresses.
   *
   * A strip of links is not a tablist and must not claim to be one — but the
   * product draws the two identically, and the audit found them behaving
   * differently: arrows moved along the settings dialog's tabs and did nothing
   * at all on the workspace's. Here the arrows move focus without following the
   * link, which is the toolbar pattern and what the reader expects from
   * something that looks like a row of tabs.
   */
  const moveFocus = (from: T, step: number) => {
    const list = enabled();
    const at = list.findIndex(item => item.id === from);
    const next = list[(((at + step) % list.length) + list.length) % list.length];
    if (next) document.getElementById(`tab-${next.id}`)?.focus();
  };
  const move = (from: T, step: number) => {
    const at = enabled().findIndex(item => item.id === from);
    go(at + step);
  };

  /* A strip of addresses is navigation, not a tablist: a screen reader that is
     told "tab" expects the panel to change without the page doing so. */
  const addresses = items.some(item => item.href !== undefined);
  const Strip = addresses ? 'nav' : 'div';

  return (
    <Strip
      ref={strip as never}
      className={uiClasses('tabs', {
        size,
        states: { measured },
        className: [`ui-tabs--${variant}`, className].filter(Boolean).join(' ')
      })}
      role={addresses ? undefined : 'tablist'}
      aria-label={label}
    >
      <span className="ui-tabs-indicator" aria-hidden="true" />
      {items.map(item =>
        item.href !== undefined ? (
          <a
            key={item.id}
            id={`tab-${item.id}`}
            href={item.href}
            aria-current={item.id === value ? 'page' : undefined}
            /* Roving, exactly as the button strip is: Tab reaches the strip
               once and the arrows walk it, rather than Tab walking through
               four addresses on the way to the page. */
            tabIndex={item.id === value ? 0 : -1}
            className={`ui-tab${item.id === value ? ' is-selected' : ''}`}
            onClick={event => onNavigate?.(event, item)}
            onKeyDown={event => {
              const current = document.activeElement?.id?.replace('tab-', '') as T | undefined;
              if (event.key === 'ArrowRight') moveFocus(current ?? value, 1);
              else if (event.key === 'ArrowLeft') moveFocus(current ?? value, -1);
              else return;
              event.preventDefault();
            }}
          >
            {item.icon && (
              <span className="ui-tab-icon" aria-hidden="true">
                {item.icon}
              </span>
            )}
            <span className="ui-tab-label">{item.label}</span>
            {item.badge !== undefined && <span className="ui-tab-badge">{item.badge}</span>}
          </a>
        ) : (
          <button
            key={item.id}
            type="button"
            role="tab"
            id={`tab-${item.id}`}
            aria-selected={item.id === value}
            aria-controls={panelId?.(item.id)}
            tabIndex={item.id === value ? 0 : -1}
            disabled={item.disabled}
            className={`ui-tab${item.id === value ? ' is-selected' : ''}`}
            onClick={() => onChange(item.id)}
            onKeyDown={event => {
              if (event.key === 'ArrowRight') move(value, 1);
              else if (event.key === 'ArrowLeft') move(value, -1);
              else return;
              event.preventDefault();
            }}
          >
            {item.icon && (
              <span className="ui-tab-icon" aria-hidden="true">
                {item.icon}
              </span>
            )}
            <span className="ui-tab-label">{item.label}</span>
            {item.badge !== undefined && <span className="ui-tab-badge">{item.badge}</span>}
          </button>
        )
      )}
    </Strip>
  );
}

export interface Crumb {
  id: string;
  label: ReactNode;
  onSelect?: () => void;
}

export interface BreadcrumbProps {
  items: ReadonlyArray<Crumb>;
  label: string;
  className?: string;
}

/**
 * Where you are, and every step back to the root. The last crumb is the page.
 *
 * A real list, which is what a trail is: the library's breadcrumbs render
 * `<nav><ol><li>`, so a reader is told how many steps there are and which one
 * they are on. This product drew it as a row of spans with a slash between
 * them, which says none of that.
 */
export function Breadcrumb({ items, label, className }: BreadcrumbProps) {
  return (
    <HeroBreadcrumbs
      aria-label={label}
      className={uiClasses('breadcrumb', { className })}
      onAction={key => items.find(item => item.id === key)?.onSelect?.()}
    >
      {items.map((item, index) => (
        <HeroBreadcrumbs.Item
          key={item.id}
          id={item.id}
          className="ui-breadcrumb-item"
          /* The last crumb is the page itself: not a link, and announced as
             where the reader already is. */
          {...(index === items.length - 1 ? {} : { href: '#' })}
        >
          {item.label}
        </HeroBreadcrumbs.Item>
      ))}
    </HeroBreadcrumbs>
  );
}

export interface LinkProps extends AnchorHTMLAttributes<HTMLAnchorElement> {
  /** `standalone` draws it as a control rather than as text in a sentence. */
  variant?: 'inline' | 'standalone';
  leading?: ReactNode;
  trailing?: ReactNode;
}

export function Link({
  variant = 'inline',
  leading,
  trailing,
  className,
  children,
  ...props
}: LinkProps) {
  return (
    <a
      {...props}
      className={uiClasses('link', {
        className: [`ui-link--${variant}`, className].filter(Boolean).join(' ')
      })}
    >
      {leading && (
        <span className="ui-link-leading" aria-hidden="true">
          {leading}
        </span>
      )}
      {children}
      {trailing && (
        <span className="ui-link-trailing" aria-hidden="true">
          {trailing}
        </span>
      )}
    </a>
  );
}

export interface PaginationProps {
  page: number;
  pageCount: number;
  onChange: (page: number) => void;
  label: string;
  previousLabel: string;
  nextLabel: string;
  className?: string;
}

export function Pagination({
  page,
  pageCount,
  onChange,
  label,
  previousLabel,
  nextLabel,
  className
}: PaginationProps) {
  if (pageCount <= 1) return null;
  /* On the library's pagination (024, T030): a real list of controls inside a
     `navigation` landmark, whose buttons are React Aria's — press, keyboard and
     disabled handled the one way every other control here handles them. The
     product's shape stays: back, where you are, forward. */
  return (
    <HeroPagination className={uiClasses('pagination', { className })} aria-label={label}>
      <HeroPagination.Content className="ui-pagination-content">
        <HeroPagination.Item>
          <HeroPagination.Previous
            className="ui-pagination-step"
            isDisabled={page <= 1}
            onPress={() => onChange(page - 1)}
          >
            {previousLabel}
          </HeroPagination.Previous>
        </HeroPagination.Item>
        <HeroPagination.Item>
          <span className="ui-pagination-position numeric" aria-current="page">
            {page} / {pageCount}
          </span>
        </HeroPagination.Item>
        <HeroPagination.Item>
          <HeroPagination.Next
            className="ui-pagination-step"
            isDisabled={page >= pageCount}
            onPress={() => onChange(page + 1)}
          >
            {nextLabel}
          </HeroPagination.Next>
        </HeroPagination.Item>
      </HeroPagination.Content>
    </HeroPagination>
  );
}

export interface ToolbarProps {
  /** What the row of controls is for — "Selection actions". */
  label: string;
  children: ReactNode;
  orientation?: 'horizontal' | 'vertical';
  className?: string;
}

/**
 * A row of controls that is one stop for Tab (024, T030).
 *
 * The library's toolbar: Tab reaches it once and the arrows walk its
 * controls, which is what a selection bar, an editor's tool row or a strip of
 * section addresses wants. A row of buttons without it is as many Tab stops as
 * it has buttons on the way to the page.
 */
export function Toolbar({ label, children, orientation = 'horizontal', className }: ToolbarProps) {
  return (
    <HeroToolbar
      aria-label={label}
      orientation={orientation}
      className={uiClasses('toolbar', { className })}
    >
      {children}
    </HeroToolbar>
  );
}
