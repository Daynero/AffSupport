/** The address keeps a window open (team/routes.ts): what opens by itself waits until it is closed. */
export const windowInAddress = (route: string): boolean =>
  /[/?&](settings|quick|updater|history|palette|process|spaceFolder|task)\b/u.test(route);
