/** Whether the manager about to open was asked for by the header's button, read once. */
let fromHeader = false;

export function noteManagerHeaderPress(
  event: Pick<MouseEvent, 'metaKey' | 'ctrlKey' | 'shiftKey'>
): void {
  // A press that opens another tab opens no manager here.
  if (event.metaKey || event.ctrlKey || event.shiftKey) return;
  fromHeader = true;
}

/** Call as the manager mounts, before the `catalog=` address is consumed. */
export function takeManagerEntry(): 'header' | 'address' | 'other' {
  const header = fromHeader;
  fromHeader = false;
  if (header) return 'header';
  return new URLSearchParams(window.location.search).has('catalog') ? 'address' : 'other';
}
