import { useCallback, useEffect, useRef, useState } from 'react';
import { analytics } from '../analytics/service';

export type Theme = 'light' | 'dark';

const STORAGE_KEY = 'theme';
const CHANGE_EVENT = 'wishly-theme-changed';
const META_LIGHT = '#7557e8';
const META_DARK = '#120e1f';
export function trackThemePreference(theme: Theme) {
  analytics.track('setting_changed', {
    setting_name: 'theme',
    setting_value: theme,
    flow_step: 'theme'
  });
}

/*
 * The theme a person wears, reported once per person and browser while it stays the same.
 * The snapshot was sent on every sign-in and token refresh — 32 495 events in a fortnight, a
 * page load each (092). `person:theme` remembers what was last reported; private mode, where
 * storage throws, reports and signs in as before.
 */
const SNAPSHOT_KEY = 'wishly.theme.analytics-snapshot.v1';

function readSnapshot(): string | null {
  try {
    return localStorage.getItem(SNAPSHOT_KEY);
  } catch {
    return null;
  }
}

function writeSnapshot(value: string) {
  try {
    localStorage.setItem(SNAPSHOT_KEY, value);
  } catch {
    /* Private mode: the next load reports again, nothing breaks. */
  }
}

/** On establishing who is signed in: the theme, unless already reported for them as it is. */
export function snapshotThemePreference(userId: string, theme: Theme) {
  const marker = `${userId}:${theme}`;
  if (readSnapshot() === marker) return;
  trackThemePreference(theme);
  writeSnapshot(marker);
}

/** A person's own change: reported as ever, and remembered so the next load does not repeat it. */
function rememberThemeChange(theme: Theme) {
  const previous = readSnapshot();
  const separator = previous?.lastIndexOf(':') ?? -1;
  if (previous && separator > 0) writeSnapshot(`${previous.slice(0, separator)}:${theme}`);
}

/** Reads the theme the FOUC-prevention inline script already committed to <html>. */
export function getInitialTheme(): Theme {
  if (typeof document !== 'undefined') {
    const attr = document.documentElement.dataset.theme;
    if (attr === 'light' || attr === 'dark') return attr;
  }
  if (typeof localStorage !== 'undefined') {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === 'light' || stored === 'dark') return stored;
  }
  return 'dark';
}

/** Commits a theme to the DOM without any transition animation. */
export function applyTheme(theme: Theme) {
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'dark' ? META_DARK : META_LIGHT);
}

type Origin = { x: number; y: number } | null;

// Duration of the theme cross-fade; kept in sync with the honeycomb veil in
// HoneycombField and the `.is-theming` transition in styles.css.
const THEME_FADE_MS = 775;
let themingTimer = 0;

/**
 * Commits the theme with a smooth cross-fade. `is-theming` is armed on the root
 * *before* the colour swap so every UI surface cross-fades from the same instant
 * as the honeycomb backdrop (HoneycombField), keeping them perfectly in step.
 */
export function transitionTheme(next: Theme, _origin: Origin) {
  const root = document.documentElement;
  root.classList.add('is-theming');
  // Flush styles so the `.is-theming` universal transition is committed *before*
  // the colour swap. Without this, the transition rule and the variable change
  // land in one restyle, so elements that gain their colour transition only from
  // `.is-theming` (e.g. header text) snap instead of cross-fading.
  void root.offsetWidth;
  applyTheme(next);
  clearTimeout(themingTimer);
  themingTimer = window.setTimeout(() => root.classList.remove('is-theming'), THEME_FADE_MS + 80);
}

export function useTheme() {
  const [theme, setThemeState] = useState<Theme>(getInitialTheme);
  const themeRef = useRef(theme);
  themeRef.current = theme;

  useEffect(() => {
    const sync = (event: Event) => {
      const fromAnotherTab = event instanceof StorageEvent;
      const next =
        event instanceof CustomEvent
          ? event.detail
          : fromAnotherTab && event.key === STORAGE_KEY
            ? event.newValue
            : null;
      if (next !== 'light' && next !== 'dark') return;
      themeRef.current = next;
      setThemeState(next);
      // A change made in another tab arrives only as a storage event, and the
      // page has to wear it too (070, T032): the controls used to follow while
      // the colours stayed where they were. Without the fade — this tab was in
      // the background when it happened.
      if (fromAnotherTab) applyTheme(next);
    };
    window.addEventListener(CHANGE_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(CHANGE_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  const setTheme = useCallback((next: Theme, origin?: Origin) => {
    if (themeRef.current === next) return;
    themeRef.current = next;
    trackThemePreference(next);
    rememberThemeChange(next);
    setThemeState(next);
    localStorage.setItem(STORAGE_KEY, next);
    transitionTheme(next, origin ?? null);
    window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: next }));
  }, []);

  const toggleTheme = useCallback(
    (origin?: Origin) => {
      setTheme(themeRef.current === 'dark' ? 'light' : 'dark', origin);
    },
    [setTheme]
  );

  return { theme, setTheme, toggleTheme };
}
