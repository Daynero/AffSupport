import type { ComponentType } from 'react';
import type { SotyToolId } from '@video-compressor/shared';
import type { AnalyticsTool } from '../analytics/events';
import type { TranslationKey } from '../i18n';
import { isInBuild, isProtected, type FeatureId } from './feature-flags';
import {
  AudioLines,
  Combine,
  Eye,
  KeyRound,
  PenLine,
  Shrink,
  SlidersHorizontal
} from 'lucide-react';
import { TOOL_TAB_PATHS } from './motion-registry';
import { recoverableLazy } from './recoverable-lazy';

/**
 * Tool pages are loaded when a tool is opened, not when the application is.
 *
 * Four full pages — a compressor, two landing tools and a transcription editor
 * with its own text engine — were in the first download for everyone, including
 * someone who came to use exactly one of them. Nothing here is shared enough to
 * justify that: each page is reached by its own route, and the router already
 * renders one at a time.
 *
 * Each page can be loaded ahead (058): a navigation to a tool waits for its
 * code (up to the skeleton delay) before it moves, and a page whose code is in
 * renders without suspending — so the route change never captures an empty
 * viewport.
 */
const compressor = recoverableLazy(
  () => import('../App'),
  module => module.default
);
const landingOptimizer = recoverableLazy(
  () => import('../landing/LandingOptimizerPage'),
  module => module.default
);
const landingPreview = recoverableLazy(
  () => import('../landing-preview/LandingPreviewPage'),
  module => module.default
);
const transcription = recoverableLazy(
  () => import('../transcription/TranscriptionPage'),
  module => module.default
);
const stitcher = recoverableLazy(
  () => import('../stitcher/StitcherPage'),
  module => module.default
);
const twoFactor = recoverableLazy(
  () => import('../two-factor/TwoFactorPage'),
  module => module.default
);
// A build without VITE_LANDING_EDITOR=on does not carry this page's code at all: the literal
// comparison is what lets the bundler drop it. Its address leads home there anyway.
const landingEditor = recoverableLazy<{ default: ComponentType }, object>(
  () =>
    import.meta.env.VITE_LANDING_EDITOR === 'on'
      ? import('../landing-editor/LandingEditorPage')
      : Promise.resolve({ default: () => null }),
  module => module.default
);

// The single source of truth for the Soty web tools. Adding a tool here
// registers its route (ProtectedSoty), its home-page tile (HomePage) and its
// path classification (routeKind) in one step.
//
// Pages are imported statically on purpose: this module is only reachable
// through the lazily loaded ProtectedSoty chunk, so every page stays in that
// one chunk — exactly as before the registry existed. Importing this module
// from eagerly loaded code (Root, main) would pull all tool pages into the
// entry bundle; keep such code off the registry.

export type WebToolStatus = 'available' | 'beta' | 'coming-soon' | 'in-development';

/**
 * Where a tool sits on the home screen.
 *
 * Tiles in one undifferentiated grid asked the reader to scan all of them every
 * time; short rows named by the errand ("video", "landing pages") let the eye
 * land on the right row first. The registry names the group and the home screen
 * draws the rows; `HOME_GROUPS` below is the reading order.
 */
export type WebToolGroup = 'video' | 'landing';

/** The groups in the order the home screen shows them. */
export const HOME_GROUPS: readonly WebToolGroup[] = ['video', 'landing'];

/**
 * A tool that runs entirely in the browser and asks the local app for nothing.
 *
 * These ids are deliberately NOT in `WEB_TOOL_REQUIREMENTS`. That map is the set
 * of agent contracts a tool page needs, and `verify-release.mjs` byte-compares
 * it against the signed, published `stable.json` — so adding a key there blocks
 * `deploy:web` until an agent release publishes it. That gate is right for a
 * tool that needs the agent and exactly wrong for one that does not: it would
 * hold a browser-only page hostage to a release it has no stake in.
 *
 * The landing editor (097) is here for the same gate, though the local app does its work: it is
 * finished behind its flag before any published agent knows it. Its page looks for the app and
 * for `landing-editor-v1` itself; once a published manifest carries it, it can become an
 * `'agent'` tool.
 */
export type BrowserToolId = 'twoFactor' | 'landingEditor';

/**
 * Where a tool actually runs.
 *
 * `'agent'` tools are gated on a connected, compatible local app — the
 * capability check, the setup dialog, the whole path that existed before this
 * field. `'browser'` tools skip all of it: there is nothing to install, so an
 * offer to install something would be a lie.
 */
export type WebToolRuntime = 'agent' | 'browser';

type WebToolShared = {
  /** Kebab-case identifier used by analytics events and route classification. */
  analyticsId: AnalyticsTool;
  path: `/${string}`;
  labelKey: TranslationKey;
  /**
   * One line under the title — what the tool does, at caption size. A tile is
   * read hundreds of times by someone who already knows the tool, so it carries
   * a reminder, not a pitch; the paragraphs that used to be here were a landing
   * page's job.
   */
  captionKey: TranslationKey;
  /** `null` has a page and no tile: it is reached from somewhere else. */
  group: WebToolGroup | null;
  icon: ComponentType;
  /** Web-only acknowledgment gate; null when the tool has no flag. */
  featureFlag: FeatureId | null;
  status: WebToolStatus;
  /** Rendered inside the ProtectedSoty chunk; its code arrives on demand. */
  page: ComponentType;
  /** Starts loading the page's code; returns nothing once it is in (058). */
  preload: () => Promise<unknown> | void;
};

export type AgentWebTool = WebToolShared & {
  runtime: 'agent';
  /** Canonical id, aligned with the SotyToolId agent contract. */
  id: SotyToolId;
  /**
   * Agent capability the tool needs. Capability tools render their own
   * pairing/onboarding while disconnected instead of the generic setup dialog,
   * and a connected agent without the capability redirects home.
   */
  capability: string | null;
};

export type BrowserWebTool = WebToolShared & {
  runtime: 'browser';
  id: BrowserToolId;
  /**
   * Absent by construction. A browser tool has no agent capability to wait for,
   * and `runtime` is the discriminant that keeps the capability checks — and
   * `toolAvailable`, whose argument is a `SotyToolId` — off this branch at the
   * type level rather than by remembering to check.
   */
  capability?: never;
};

/**
 * Discriminated on `runtime`, so a branch that has established "this is an agent
 * tool" also has a `SotyToolId` in hand, and a browser tool cannot be passed to
 * a capability check by accident.
 */
export type WebTool = AgentWebTool | BrowserWebTool;

/**
 * A tool ships as 'in-development' while its feature flag is still protected;
 * flipping the flag in feature-flags.ts releases it without touching the
 * registry. 'coming-soon' entries would set their status explicitly.
 */
function statusFor(featureFlag: FeatureId | null): WebToolStatus {
  return featureFlag && isProtected(featureFlag) ? 'in-development' : 'available';
}

// Declaration order is the tie-breaker; `catalogueTools` below is what the
// home screen actually renders.
export const webTools: readonly WebTool[] = [
  {
    id: 'compressor',
    runtime: 'agent',
    analyticsId: 'compressor',
    path: '/compressor',
    labelKey: 'videoCompressor',
    captionKey: 'videoCompressorCaption',
    group: 'video',
    icon: Shrink,
    featureFlag: 'videoCompressor',
    status: statusFor('videoCompressor'),
    capability: null,
    page: compressor.Component,
    preload: compressor.preload
  },
  {
    // Placed next to the compressor: the two share a screen library and answer the same
    // question — "same video, new photo" goes here, "make it smaller" goes there.
    id: 'stitcher',
    runtime: 'agent',
    analyticsId: 'stitcher',
    path: '/stitcher',
    labelKey: 'videoStitcher',
    captionKey: 'videoStitcherCaption',
    group: 'video',
    icon: Combine,
    featureFlag: 'videoStitcher',
    status: statusFor('videoStitcher'),
    capability: 'stitcher',
    page: stitcher.Component,
    preload: stitcher.preload
  },
  {
    id: 'transcription',
    runtime: 'agent',
    analyticsId: 'transcription',
    path: '/transcription',
    labelKey: 'transcription',
    captionKey: 'transcriptionCaption',
    group: 'video',
    icon: AudioLines,
    featureFlag: 'transcription',
    status: statusFor('transcription'),
    capability: null,
    page: transcription.Component,
    preload: transcription.preload
  },
  {
    // The Landing Optimizer stays visible in the catalogue before the local
    // app is installed. Agent capabilities only determine whether it opens.
    // The two landing tools are deliberately apart: one changes a landing and
    // one only looks at them, and the gallery is the rarer errand.
    id: 'landingOptimizer',
    runtime: 'agent',
    analyticsId: 'landing-optimizer',
    path: '/landing-optimizer',
    labelKey: 'landingOptimizer',
    captionKey: 'landingOptimizerCaption',
    group: 'landing',
    icon: SlidersHorizontal,
    featureFlag: 'landingOptimizer',
    status: statusFor('landingOptimizer'),
    capability: 'landing',
    page: landingOptimizer.Component,
    preload: landingOptimizer.preload
  },
  {
    // The keys people saved before the code moved onto the home page itself. The
    // page keeps them, and only those who have some are shown the way to it.
    id: 'twoFactor',
    runtime: 'browser',
    analyticsId: 'two-factor',
    path: '/2fa',
    labelKey: 'twoFactorNotebook',
    captionKey: 'twoFactorNotebookCaption',
    group: null,
    icon: KeyRound,
    featureFlag: 'twoFactorNotebook',
    status: statusFor('twoFactorNotebook'),
    page: twoFactor.Component,
    preload: twoFactor.preload
  },
  {
    id: 'landingPreview',
    runtime: 'agent',
    analyticsId: 'landing-preview',
    path: '/landing-preview',
    labelKey: 'landingGallery',
    captionKey: 'landingGalleryCaption',
    group: 'landing',
    icon: Eye,
    featureFlag: 'landingPreview',
    status: statusFor('landingPreview'),
    capability: 'landing-preview',
    page: landingPreview.Component,
    preload: landingPreview.preload
  },
  {
    id: 'landingEditor',
    runtime: 'browser',
    analyticsId: 'landing-editor',
    path: '/landing-editor',
    labelKey: 'landingEditor',
    captionKey: 'landingEditorCaption',
    group: 'landing',
    icon: PenLine,
    featureFlag: 'landingEditor',
    status: statusFor('landingEditor'),
    page: landingEditor.Component,
    preload: landingEditor.preload
  }
];

/**
 * What a tile is worth arriving at, in order: something you can use, then
 * something you can try, then something that is not there yet.
 */
const STATUS_ORDER: Record<WebToolStatus, number> = {
  available: 0,
  beta: 1,
  'coming-soon': 2,
  'in-development': 3
};

/**
 * The catalogue as the home screen shows it.
 *
 * Sorted rather than hand-ordered, because a tool's status follows its feature
 * flag: flipping one released the 2FA wallet without anybody remembering to move
 * its tile, and the next flag flip would have left the order stale in the same
 * way. `sort` is stable, so tools of equal standing keep the order they are
 * declared in above — which is still where the deliberate grouping lives.
 */
export const catalogueTools: readonly WebTool[] = webTools
  .filter(tool => tool.group !== null)
  .sort((first, second) => STATUS_ORDER[first.status] - STATUS_ORDER[second.status]);

/**
 * The catalogue as rows: one per group, in `HOME_GROUPS` order, each keeping
 * the catalogue's own order inside it. A group with nothing in it is not a row.
 */
export function catalogueByGroup(): ReadonlyArray<{
  group: WebToolGroup;
  tools: readonly WebTool[];
}> {
  return HOME_GROUPS.map(group => ({
    group,
    tools: catalogueTools.filter(tool => tool.group === group)
  })).filter(row => row.tools.length > 0);
}

/** The tools behind the strip of tabs, in the strip's order (lib/motion-registry.ts). */
export const toolTabs: readonly WebTool[] = TOOL_TAB_PATHS.flatMap(
  path => webTools.find(tool => tool.path === path) ?? []
);

/** Whether this build carries the tool at all: no tile and no address otherwise. */
export function isOffered(tool: WebTool): boolean {
  return !tool.featureFlag || isInBuild(tool.featureFlag);
}

export function toolByPath(path: string): WebTool | undefined {
  return webTools.find(tool => tool.path === path);
}

/** Classifies a pathname as a registered tool route or the home screen. */
export function routeKind(path: string): 'home' | AnalyticsTool {
  return toolByPath(path)?.analyticsId ?? 'home';
}
