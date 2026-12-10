import ReactDOM from 'react-dom/client';
import { consumePairingToken, pairingToken } from '../api/pairing-token';
import { createActivityClient } from './activity-client';
import { WidgetApp } from './WidgetApp';
import { loadWidgetLanguage, widgetLanguage, widgetTranslator } from './widget-i18n';
import type { WidgetMode } from './model';
// The widget's own cascade: the token layer, the reset and its two sheets — not the
// application's stylesheet, which is the largest file the product ships.
import './widget-entry.css';

/**
 * The activity widget's entry (Finder widget): a page of its own, opened by the agent at
 * `/local/widget` inside the menu-bar window. It shares the component inventory and the
 * dictionaries with the application and nothing else — no router, no sign-in, no Supabase.
 */

// The agent hands its session over in the fragment of the page it opens, as `/local` does.
consumePairingToken();

const params = new URLSearchParams(location.search);
const root = document.documentElement;

/*
 * The theme follows the system, as the menu bar beside it does; `?theme=` pins it (the shell
 * may pass the appearance it draws the icon in). Set before the first render, so nothing flashes.
 */
const dark = window.matchMedia('(prefers-color-scheme: dark)');
const pinned = params.get('theme');
function applyTheme() {
  const theme = pinned === 'light' || pinned === 'dark' ? pinned : dark.matches ? 'dark' : 'light';
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
}
applyTheme();
dark.addEventListener('change', applyTheme);

let saved: string | null = null;
try {
  saved = localStorage.getItem('language');
} catch {
  // Storage refused: the system's languages decide.
}
const language = widgetLanguage(
  location.search,
  saved,
  navigator.languages ?? [navigator.language]
);
root.lang = language;

const mode: WidgetMode = params.get('mode') === 'pill' ? 'pill' : 'list';
// Copy only: the shell is the one that knows the platform, and the page only needs the word.
const platform = /Windows/u.test(navigator.userAgent) ? 'windows' : 'mac';
const client = createActivityClient(pairingToken);

void loadWidgetLanguage(language)
  .catch(() => {
    // A dictionary that will not load leaves the keys; the counts and names still read.
  })
  .then(() => {
    const container = document.getElementById('root');
    if (!container) return;
    ReactDOM.createRoot(container).render(
      <WidgetApp
        client={client}
        t={widgetTranslator(language)}
        platform={platform}
        initialMode={mode}
      />
    );
  });
