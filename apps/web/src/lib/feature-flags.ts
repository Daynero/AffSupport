import { useEffect, useState } from 'react';

// A lightweight, web-only acknowledgment gate for features that are still
// being finished but need to ship to production for testing. It is
// deliberately NOT security: it only asks the user to confirm they understand
// the feature is a work in progress before opening it, so casual users do not
// stumble into an unfinished tool unaware. It does not touch the local agent,
// its API, its endpoints, or any of its logic.
//
// To open a feature to everyone without the warning, flip its `protected`
// flag to false.

export type FeatureId =
  | 'videoCompressor'
  | 'landingOptimizer'
  | 'landingPreview'
  | 'transcription'
  | 'teamWorkspace'
  | 'videoStitcher'
  | 'studio'
  | 'landingEditor';

type FeatureFlag = {
  protected: boolean;
  /** A feature only some builds carry. In a build that answers `false` it does not exist: no
   * tile, no address, and nothing in the browser can switch it on. */
  inBuild?: () => boolean;
};

export const featureFlags: Record<FeatureId, FeatureFlag> = {
  videoCompressor: { protected: false },
  landingOptimizer: { protected: false },
  landingPreview: { protected: false },
  // Transcription is available to beta testers without a development-warning
  // acknowledgment. Its beta label is presentation-only in the tool registry.
  transcription: { protected: false },
  // Team workspace is controlled by membership authorization, not a
  // browser-local development acknowledgement.
  teamWorkspace: { protected: false },
  // Released: the agent contract `stitcher: 1` ships in the published manifest,
  // so every build that can open the page can also run it. The acknowledgement
  // was there for the window before that release, and that window is closed.
  videoStitcher: { protected: false },
  // The studio, a tab of a space, is still being finished: its auto inserts need an agent
  // with the `inserts` contract and the `inserts-plan` function with its migration, neither of
  // which is in production yet. Locked, the tab is not shown; its address asks first.
  studio: { protected: true },
  // The landing editor (097) needs an agent with `landing-editor-v1` and the `landing-text`
  // function with its migrations, none of which is in production yet. So a build carries it
  // only by saying so in its own environment, as the beta does.
  landingEditor: { protected: false, inBuild: () => import.meta.env.VITE_LANDING_EDITOR === 'on' }
};

const STORAGE_PREFIX = 'wishly.feature-unlock.';
const UNLOCK_EVENT = 'wishly-feature-unlock';

/**
 * «Copy link» on a file of a space on Soty's storage gives a public address, `/s/…` of the files
 * host. The host in production does not answer it yet, so a build says it may be given
 * (VITE_PUBLIC_FILE_LINKS=on; the beta's does, `vite.config.ts`). Without it the action copies the
 * file's address inside Soty, for the members of the space, as it did in 1.8.5.
 */
export const publicFileLinks = (): boolean => import.meta.env.VITE_PUBLIC_FILE_LINKS === 'on';

export function isInBuild(feature: FeatureId): boolean {
  return featureFlags[feature].inBuild?.() ?? true;
}

export function isProtected(feature: FeatureId): boolean {
  return featureFlags[feature].protected;
}

export function isUnlocked(feature: FeatureId): boolean {
  if (!isProtected(feature)) return true;
  try {
    return localStorage.getItem(STORAGE_PREFIX + feature) === 'true';
  } catch {
    // Storage blocked (private mode, etc.) — treat as locked until unlocked.
    return false;
  }
}

/** A protected feature this browser has not unlocked yet. */
export function isLocked(feature: FeatureId): boolean {
  return isProtected(feature) && !isUnlocked(feature);
}

/**
 * Persist the user's "I understand this is a work in progress" acknowledgment
 * for this browser and notify listeners so locked UI opens up.
 */
export function unlockFeature(feature: FeatureId): void {
  try {
    localStorage.setItem(STORAGE_PREFIX + feature, 'true');
  } catch {
    // Storage unavailable — the unlock still applies for this tab via the event.
  }
  window.dispatchEvent(new Event(UNLOCK_EVENT));
}

/** Reactively track whether a feature is currently locked for this browser. */
export function useFeatureLock(feature: FeatureId): boolean {
  const [locked, setLocked] = useState(() => isLocked(feature));
  useEffect(() => {
    const update = () => setLocked(isLocked(feature));
    update();
    window.addEventListener(UNLOCK_EVENT, update);
    // `storage` fires when another tab unlocks the same feature.
    window.addEventListener('storage', update);
    return () => {
      window.removeEventListener(UNLOCK_EVENT, update);
      window.removeEventListener('storage', update);
    };
  }, [feature]);
  return locked;
}

const ASK_EVENT = 'wishly-feature-ask';
let asked: { feature: FeatureId; then: () => void } | null = null;

/**
 * Asks before a locked feature opens from inside a page (the studio's tab): the app shell shows
 * the question (FeatureLockQuestion), and `then` runs once the reader goes on. An open feature
 * runs `then` at once.
 */
export function askToUnlock(feature: FeatureId, then: () => void): void {
  if (!isLocked(feature)) return then();
  asked = { feature, then };
  window.dispatchEvent(new Event(ASK_EVENT));
}

/** The question asked now, if any, and the way to put it away. */
export function useUnlockQuestion(): [typeof asked, () => void] {
  const [question, setQuestion] = useState(asked);
  useEffect(() => {
    const update = () => setQuestion(asked);
    update();
    window.addEventListener(ASK_EVENT, update);
    return () => window.removeEventListener(ASK_EVENT, update);
  }, []);
  const close = () => {
    asked = null;
    window.dispatchEvent(new Event(ASK_EVENT));
  };
  return [question, close];
}

/** Temporary pre-announcement presentation switch; server access stays authoritative.
 * Enable with the workspace announcement to restore the retained plans/contact page. */
export const workspaceAnnouncementEnabled = true;

/*
 * Behaviour flags (070): a change of habit that rides the beta before it rides production.
 * Unlike the acknowledgements above these gate nothing — they choose between two working
 * paths, and the old one stays intact until the flag is removed.
 */
export type BehaviourFlag = 'explorerInlineSearch' | 'updateButton' | 'whatsNew';

const BEHAVIOUR_PREFIX = 'soty.flag.';

/** On in a dev build and on the beta; a browser can override it either way (`on` / `off`). */
const BEHAVIOUR_DEFAULTS: Record<BehaviourFlag, () => boolean> = {
  // 070 US3: the explorer's search is the toolbar field, its results take the list's place.
  explorerInlineSearch: () =>
    import.meta.env.DEV === true || import.meta.env.VITE_APP_ENVIRONMENT === 'beta',
  // 098: the header's update button and its reminders. Off everywhere until the owner's word;
  // a build that is to show it says so in its own environment, as the beta does.
  updateButton: () => import.meta.env.VITE_UPDATE_BUTTON === 'on',
  // «What's new»: off until the release's contents are settled; the beta's build says `on`.
  whatsNew: () => import.meta.env.VITE_WHATS_NEW === 'on'
};

export function behaviourFlag(flag: BehaviourFlag): boolean {
  try {
    const override = localStorage.getItem(BEHAVIOUR_PREFIX + flag);
    if (override === 'on') return true;
    if (override === 'off') return false;
  } catch {
    // Storage blocked: the build's default.
  }
  return BEHAVIOUR_DEFAULTS[flag]();
}
