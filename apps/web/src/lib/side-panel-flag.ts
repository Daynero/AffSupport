/**
 * Whether a file, a launch and a task open in the panel beside their list instead of a window
 * over it. A build switch: on in the beta, off everywhere else until the owner has accepted it.
 * A constant, so a build without it carries none of the panel's branches.
 */
export const SIDE_PANEL: boolean = import.meta.env.VITE_APP_ENVIRONMENT === 'beta';
