/** The curves of the home page's shows, and the only way they write to the page. */

export const clamp = (value: number, low = 0, high = 1) => Math.min(high, Math.max(low, value));
export const mix = (from: number, to: number, share: number) => from + (to - from) * share;
/** Soft at both ends. */
export const ease = (share: number) => {
  const q = clamp(share);
  return q * q * (3 - 2 * q);
};
/** How far `t` is between two moments, evenly. */
export const lin = (from: number, to: number, t: number) => clamp((t - from) / (to - from));
/** The same, soft at both ends. */
export const seg = (from: number, to: number, t: number) => ease((t - from) / (to - from));
/** Goes a little past the end and comes back. */
export const spring = (q: number) =>
  q <= 0 ? 0 : q >= 1 ? 1 : 1 - (1 - q) ** 3 * Math.cos(q * 5.2);

const written = new WeakMap<Element, Map<string, string | boolean>>();

/** True when the value differs from the last one written, and remembers it. */
function changed(element: Element, key: string, value: string | boolean) {
  let known = written.get(element);
  if (!known) written.set(element, (known = new Map()));
  if (known.get(key) === value) return false;
  known.set(key, value);
  return true;
}

/** Writes a style (or a custom property) only when it changed. */
export function put(element: HTMLElement | SVGElement, property: string, value: string) {
  if (changed(element, property, value)) element.style.setProperty(property, value);
}

export function say(element: HTMLElement, text: string) {
  if (changed(element, 'text', text)) element.textContent = text;
}

export function flag(element: HTMLElement, name: string, on: boolean) {
  if (changed(element, `.${name}`, on)) element.classList.toggle(name, on);
}

export const fade = (element: HTMLElement | SVGElement, value: number) =>
  put(element, 'opacity', value < 0.004 ? '0' : value > 0.996 ? '1' : value.toFixed(3));

export const move = (element: HTMLElement | SVGElement, value: string) =>
  put(element, 'transform', value);

/** Fills a bar. Never quite zero: a zero scale drops the layer. */
export const fill = (element: HTMLElement, share: number) =>
  move(element, `scaleX(${Math.max(0.0001, share).toFixed(4)})`);
