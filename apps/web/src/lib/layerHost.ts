/**
 * Where everything that floats above the page is put: menus, tips, dialogs and toasts.
 *
 * It is one element at the end of the body. On the full screen the browser draws the full-screen
 * element and nothing beside it, so the host moves into that element and comes back when it ends.
 * It is the host that moves and not each layer: a layer given another container is made anew, and a
 * dialog would lose what the person had typed.
 */
import { useSyncExternalStore } from 'react';

let host: HTMLElement | null = null;

/**
 * The element on the full screen, where a layer has to be inside it to be seen. Not the whole
 * document, and not a bare video or frame: those draw no children.
 */
const fullScreen = (): Element | null => {
  const full = document.fullscreenElement;
  return full?.matches('body :not(video, iframe)') ? full : null;
};

function home(layers: HTMLElement): Element {
  const full = fullScreen();
  // A player inside a dialog: the dialog cannot be put inside its own player.
  return full && !layers.contains(full) ? full : document.body;
}

function makeHost(): HTMLElement {
  const element = document.createElement('div');
  // No box of its own, so a layer is placed and drawn as if it stood in the body itself.
  element.className = 'contents';
  element.dataset.layerHost = '';
  return element;
}

function settle() {
  if (!host) return;
  const parent = home(host);
  if (host.parentElement === parent) return;
  const focused = host.contains(document.activeElement) ? document.activeElement : null;
  try {
    // Moves without a restart: motions go on and the focus stays. Older browsers do not have it.
    (parent as Element & { moveBefore(node: Node, before: Node | null): void }).moveBefore(
      host,
      null
    );
  } catch {
    parent.appendChild(host);
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
  }
}

/** The element to portal a dialog to. Only where there is a document. */
export function layerHost(): HTMLElement {
  if (!host) {
    host = makeHost();
    document.addEventListener('fullscreenchange', settle);
  }
  if (!host.isConnected) home(host).appendChild(host);
  return host;
}

/**
 * The same for what opens for a moment: a menu, a list, a tip, a toast. A player on the full
 * screen may stand inside a dialog; its menus then go into the player, and the dialog stays.
 */
export function popupHost(): HTMLElement {
  const layers = layerHost();
  const full = fullScreen();
  if (!full || !layers.contains(full)) return layers;
  const own = full.querySelector<HTMLElement>(':scope > [data-layer-host]');
  return own ?? full.appendChild(makeHost());
}

const onFullScreen = (changed: () => void) => {
  document.addEventListener('fullscreenchange', changed);
  return () => document.removeEventListener('fullscreenchange', changed);
};

/** `popupHost` for a layer that is on the page all the time and has to follow the full screen. */
export const usePopupHost = (): HTMLElement | null =>
  useSyncExternalStore(onFullScreen, popupHost, () => null);

/**
 * Whether a window (or a menu, by `what`) is open for the person. One that is only kept is not:
 * a montage that is being exported stays in the page, hidden, and the keys are not its.
 */
export const windowOpen = (what = '[role="dialog"]'): boolean =>
  [...document.querySelectorAll(what)].some(found => !found.closest('[hidden]'));
