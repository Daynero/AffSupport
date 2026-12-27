/**
 * What a build of the site carries, said once and for every build: the runner's release, next:quick,
 * a deploy by hand, the packaged app and CI all read this file through `vite.config.ts`. An
 * environment file cannot change it, so no build can lose a feature because one machine did not
 * have a line.
 *
 * To put a feature into the release, set its `release`. A switch whose two values differ hides
 * something from people that the beta shows, and says why in `hidden`; `tests/build-switches.test.ts`
 * holds the whole list of such differences.
 */
interface BuildSwitch {
  readonly release: boolean | 'on' | 'off';
  readonly beta: boolean | 'on' | 'off';
  /** Why people do not have it yet, and what has to happen first. */
  readonly hidden?: string;
}

export const BUILD_SWITCHES = {
  /** A file, a launch and a task open in the panel beside their list, not in a window over it. */
  VITE_SIDE_PANEL: { release: true, beta: true },
  /** The landing editor (097), a tab of a space. */
  VITE_LANDING_EDITOR: { release: 'on', beta: 'on' },
  /** The news of a release, once after an update and in the account menu. */
  VITE_WHATS_NEW: { release: 'on', beta: 'on' },
  /** The header's update button (098), its window and its reminders. */
  VITE_UPDATE_BUTTON: { release: 'on', beta: 'on' },
  /** «Copy link» on a file of an R2 space gives a public address, `/s/…` of the files host. */
  VITE_PUBLIC_FILE_LINKS: {
    release: 'off',
    beta: 'on',
    hidden:
      'files.soty.pp.ua answers /s/… with 404 until its Worker (apps/catalog-image-delivery) is deployed; the action copies the address inside Soty'
  }
} as const satisfies Record<string, BuildSwitch>;

export type BuildSwitchName = keyof typeof BUILD_SWITCHES;

const switches = Object.entries(BUILD_SWITCHES) as [BuildSwitchName, BuildSwitch][];

/** The literals Vite writes into the code, so a build without a feature carries none of it. */
export function buildSwitchDefines(mode: string): Record<string, string> {
  return Object.fromEntries(
    switches.map(([name, value]) => [
      `import.meta.env.${name}`,
      JSON.stringify(mode === 'beta' ? value.beta : value.release)
    ])
  );
}

/** The same for the tests: they see the product people get, and stub what they need otherwise. */
export function releaseSwitchEnvironment(): Record<string, string> {
  // An environment holds only strings, and the string 'false' is true: off is the empty one.
  return Object.fromEntries(
    switches.map(([name, value]) => [name, value.release === false ? '' : String(value.release)])
  );
}
