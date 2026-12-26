import type { Language } from '../i18n';
import type { WidgetMode } from './model';

/**
 * The page ↔ native window bridge of the activity widget (Finder widget, CONTRACT «Місток»).
 *
 * The widget page lives in a borderless, transparent native window: an `NSPanel` with a
 * `WKWebView` on the Mac, a WebView2 host on Windows later. The window cannot know how big
 * the page wants to be, or when the person collapses it, so the page tells it; and the window
 * opens the page in a mode of its own choosing, so it tells the page.
 *
 * One module picks the transport, so nothing else in the page knows which shell it is in. In a
 * plain browser — the `/design` showcase, a developer's tab — there is no shell and every
 * message is dropped.
 */

export type ShellMessage =
  | { type: 'size'; width: number; height: number }
  | { type: 'collapse' }
  | { type: 'expand' }
  | { type: 'close' };

export interface SotyWidgetApi {
  setMode(mode: WidgetMode): void;
  /** The person chose another language in Soty while the page was open. */
  setLanguage(language: Language): void;
}

interface ShellHost {
  webkit?: { messageHandlers?: { soty?: { postMessage(message: unknown): void } } };
  chrome?: { webview?: { postMessage(message: unknown): void } };
  sotyWidget?: SotyWidgetApi;
}

type Transport = (message: ShellMessage) => void;

/** The shell's channel, or null in a plain browser. Looked up per message: a host may attach late. */
export function shellTransport(host: object = window): Transport | null {
  const shell = host as ShellHost;
  const mac = shell.webkit?.messageHandlers?.soty;
  if (mac) return message => mac.postMessage(message);
  const windows = shell.chrome?.webview;
  if (windows) return message => windows.postMessage(message);
  return null;
}

/** Sends a message to the native window. Returns whether there was a window to send it to. */
export function postToShell(message: ShellMessage, host: object = window): boolean {
  const send = shellTransport(host);
  if (!send) return false;
  try {
    send(message);
    return true;
  } catch {
    // A shell that is tearing its view down refuses messages; the page has nothing to undo.
    return false;
  }
}

/**
 * Reports the element's size after every change of layout, in whole CSS pixels, so the window
 * can fit it. A size equal to the last one sent is not sent again: the shell resizes a window
 * for each message, and a resize it did not need is a visible jitter.
 */
export function observeWidgetSize(element: Element, host: object = window): () => void {
  if (typeof ResizeObserver === 'undefined') return () => {};
  let last = '';
  const report = () => {
    const box = element.getBoundingClientRect();
    const width = Math.ceil(box.width);
    const height = Math.ceil(box.height);
    const key = `${width}x${height}`;
    if (key === last || width === 0 || height === 0) return;
    if (postToShell({ type: 'size', width, height }, host)) last = key;
  };
  const observer = new ResizeObserver(report);
  observer.observe(element);
  report();
  return () => observer.disconnect();
}

/**
 * Gives the shell its handle: `window.sotyWidget.setMode("list" | "pill")`, called after the
 * window is shown from the icon, and `setLanguage("en" | "uk")`. Anything else is ignored — it arrives from another program.
 */
export function exposeWidgetApi(
  setMode: (mode: WidgetMode) => void,
  setLanguage: (language: Language) => void,
  host: object = window
): () => void {
  const shell = host as ShellHost;
  const api: SotyWidgetApi = {
    setMode(mode) {
      if (mode === 'list' || mode === 'pill') setMode(mode);
    },
    setLanguage(language) {
      if (language === 'en' || language === 'uk') setLanguage(language);
    }
  };
  shell.sotyWidget = api;
  return () => {
    if (shell.sotyWidget === api) delete shell.sotyWidget;
  };
}
