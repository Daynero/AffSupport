/**
 * This browser's own name, as the server and the projects know it: a random one it gave itself.
 * It says which browser wrote a project last and which one is making its export, nothing else.
 */

const KEY = 'soty.studio.device';
let own: string | null = null;

export function studioDevice(): string {
  if (own) return own;
  try {
    // Read back after writing: two tabs that start together settle on one name.
    if (!localStorage.getItem(KEY)) localStorage.setItem(KEY, crypto.randomUUID());
    own = localStorage.getItem(KEY);
  } catch {
    /* no storage: the name lasts as long as the page */
  }
  return (own ??= crypto.randomUUID());
}
