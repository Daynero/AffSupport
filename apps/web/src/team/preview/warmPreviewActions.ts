/**
 * The viewer's header actions, fetched on their own (090, FR-035).
 *
 * The explorer calls `warmPreviewActions` the moment a file is opened, so the chunk is on its way
 * while the viewer draws; the viewer's own lazy import shares the one request.
 */
export const loadPreviewActions = () => import('./PreviewActions');

export function warmPreviewActions(): void {
  void loadPreviewActions();
}
