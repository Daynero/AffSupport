/**
 * The explorer's commands for callers outside it (the command palette). No React, no i18n, no
 * analytics: the palette's chunk imports this file, so it must stay free of anything heavy. The
 * mounted toolbar registers the handler and sends the analytics event itself.
 */
export type ExplorerCommand = 'upload' | 'new-folder';

/** Answers whether the explorer took the command; it must act synchronously when it does. */
export type ExplorerCommandHandler = (command: ExplorerCommand) => boolean;

let handler: ExplorerCommandHandler | null = null;

/** Registers the mounted toolbar's handler; the returned function removes it again. */
export function registerExplorerCommands(next: ExplorerCommandHandler): () => void {
  handler = next;
  return () => {
    if (handler === next) handler = null;
  };
}

/**
 * Runs the command in the explorer. It runs inside the caller's gesture, so the file picker can
 * open without an `await` first. `false`: nothing is mounted, or the command cannot be done here
 * (no right to upload, the trash is open).
 */
export function runExplorerCommand(command: ExplorerCommand): boolean {
  return handler ? handler(command) : false;
}
