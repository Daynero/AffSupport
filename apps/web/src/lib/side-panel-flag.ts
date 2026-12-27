/**
 * Whether a file, a launch and a task open in the panel beside their list instead of a window
 * over it. On in every build since the owner's word of 27.12.2026 (`build-switches.ts`); a literal,
 * so a build carries only one of the two ways.
 */
export const SIDE_PANEL = import.meta.env.VITE_SIDE_PANEL as boolean;
