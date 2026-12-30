/**
 * Release identity is intentionally separate from the API contract version.
 *
 * Every published build gets a new PRODUCT_VERSION and BUILD_NUMBER. Published
 * tags/assets are immutable. AGENT_API_VERSION changes only when the web/agent
 * contract is incompatible, while the supported range lets a web release keep
 * working with older compatible agents.
 */
export const PRODUCT_VERSION = '1.8.8';
export const BUNDLE_VERSION = '1.8.8';
export const BUILD_NUMBER = '117';
export const RELEASE_CHANNEL = 'stable';

/**
 * The hosted backend a production agent calls on its own, with no browser tab
 * to hand it the address: native restitch and catalog video recovery. It is the
 * project the production web build is paired with (VITE_SUPABASE_URL in
 * apps/web/.env.production); a test holds the two equal. A beta agent never
 * sees it -- it is pinned to the local stack.
 */
export const PRODUCTION_BACKEND_ORIGIN = 'https://yvvvignywfmbdgkcxtfk.supabase.co';

/**
 * The Soty rebrand renamed the installed bundle from
 * "Wishly Agent.app" to "Soty.app", so replacing the
 * old app in place is impossible and mixed-brand pairs must not connect.
 * The API version is raised to force a clean upgrade path: the hosted page
 * tells an old agent to download Soty instead of half-working.
 */
export const AGENT_API_VERSION = 6;
export const MIN_SUPPORTED_AGENT_API_VERSION = 6;
export const MAX_SUPPORTED_AGENT_API_VERSION = 6;

/** User-facing product names. Technical identifiers (bundle id, npm scope,
 * the `product` handshake value, lock/support paths handled by the agent)
 * intentionally do not derive from these. */
export const PRODUCT_NAME = 'Soty';
export const AGENT_PRODUCT_NAME = 'Soty';

/**
 * Single source for brand URLs. Keep this constant and config/production.env
 * synchronized when moving the hosted app to another canonical origin.
 */
export const PRODUCTION_SITE_ORIGIN = 'https://soty.pp.ua';

/**
 * The second address of the same production (feature 051): a release candidate
 * is published here first, tested on real data by the owner and listed testers,
 * and only then promoted byte for byte to PRODUCTION_SITE_ORIGIN. It is the
 * `next` branch alias of the production Cloudflare Pages project behind a
 * proxied CNAME. It is trusted exactly where the production origin is trusted
 * and nowhere else -- never as a wildcard and never in beta.
 */
export const PREVIEW_SITE_ORIGIN = 'https://next.soty.pp.ua';
export const PREVIEW_BRANCH = 'next';

/** True only for the two exact origins one production bundle is served from. */
export function isSotySiteOrigin(origin: string | null | undefined): boolean {
  return origin === PRODUCTION_SITE_ORIGIN || origin === PREVIEW_SITE_ORIGIN;
}
export const HELP_URL = `${PRODUCTION_SITE_ORIGIN}/help`;

export const BUILD_ID = `${PRODUCT_VERSION}+${BUILD_NUMBER}`;
export const RELEASE_TAG = `v${PRODUCT_VERSION}`;
export const RELEASE_ARTIFACT_NAME = releaseArtifactName('macos-arm64');
export const RELEASE_DOWNLOAD_URL = `https://github.com/Daynero/AffSupport/releases/download/${RELEASE_TAG}/${RELEASE_ARTIFACT_NAME}`;
/** Intel availability still requires an authenticated channel artifact. */
export const RELEASE_ARTIFACT_NAME_MACOS_X64 = releaseArtifactName('macos-x64');
export const RELEASE_DOWNLOAD_URL_MACOS_X64 = `https://github.com/Daynero/AffSupport/releases/download/${RELEASE_TAG}/${RELEASE_ARTIFACT_NAME_MACOS_X64}`;

/**
 * Windows installer produced by packaging/windows-installer.iss, attached to the
 * same immutable tag as the DMG (docs/WINDOWS.md).
 */
export const RELEASE_ARTIFACT_NAME_WINDOWS = releaseArtifactName('windows-x64');
export const RELEASE_DOWNLOAD_URL_WINDOWS = `https://github.com/Daynero/AffSupport/releases/download/${RELEASE_TAG}/${RELEASE_ARTIFACT_NAME_WINDOWS}`;

/**
 * Platforms a stable release MUST ship. Every gate reads this list, so making a
 * platform release-blocking is a single edit here rather than a change spread
 * across the verification scripts.
 *
 * Windows became release-blocking in 1.0.1 after the hosted pipeline passed its
 * install/use/uninstall smoke. A missing artifact on either supported platform
 * now blocks the web deploy and the other package from being presented as a
 * complete stable release.
 */
export const REQUIRED_RELEASE_PLATFORMS: readonly ReleasePlatform[] = [
  'macos-arm64',
  'macos-x64',
  'windows-x64'
];

/** Historical signed channels keep their authenticated platform set. Never invent Intel in old releases. */
export function historicalReleasePlatforms(manifest: StableReleaseManifest): ReleasePlatform[] {
  if (manifest.platformSetVersion === 2) return [...REQUIRED_RELEASE_PLATFORMS];
  return REQUIRED_RELEASE_PLATFORMS.filter(platform => Object.hasOwn(manifest.artifacts, platform));
}

/** Download URL for each platform, derived so no gate hard-codes a link. */
export const RELEASE_DOWNLOAD_URLS: Partial<Record<ReleasePlatform, string>> = {
  'macos-arm64': RELEASE_DOWNLOAD_URL,
  'macos-x64': RELEASE_DOWNLOAD_URL_MACOS_X64,
  'windows-x64': RELEASE_DOWNLOAD_URL_WINDOWS
};

/**
 * Product versions identify immutable binaries. Contracts identify whether a
 * particular local tool can safely serve a particular web client. Keeping the
 * two separate prevents a newer development build from being offered a stable
 * downgrade and lets compatible older builds keep working.
 */
export const CORE_CONTRACT_VERSION = 1;
export const AGENT_TOOL_CONTRACTS = {
  teamBackgroundRecovery: 1,
  compressor: 3,
  imageEmbedding: 2,
  // Optional explicit gallery choice; old agents keep their existing random mode.
  imageSelection: 1,
  landingOptimizer: 2,
  landingPreview: 2,
  transcription: 6,
  // 3 (057): reads and writes a Soty space on R2 — the source from the files host with Range,
  // the result as a multipart with Content-MD5 parts. Contract 2 stays what it was for Drive.
  teamWorkspace: 3,
  // Background landing renders for team spaces (011). Absent from
  // WEB_TOOL_REQUIREMENTS for the same reason as `power`: it is a capability
  // read directly from the contract (teamBackgroundRenderSupported in shared),
  // never a tool page, so an older agent is not asked rather than rejected.
  teamBackgroundRender: 1,
  // The stitcher rebuilds a video's edge screens without re-encoding its body (014). Its
  // own contract rather than a compressor revision: the two tools share the image library
  // but nothing of the encode path, and an agent can serve one without the other.
  stitcher: 1,
  // Holding a running team operation's local work (015). Its own key, like
  // teamBackgroundRender above and for the same reason: it is a capability the
  // interface asks about, not a tool page, so an older agent simply keeps the
  // pause button hidden instead of being told it is out of date.
  teamProcessPause: 1,
  // Making a poster frame for a video Google Drive never made a thumbnail for.
  // Same shape of capability: without it the tile keeps the kind glyph, which
  // is exactly where it was before.
  teamPosterFrame: 1,
  teamRestitchAutomaticFrame: 1,
  // Re-stitch screens drawn from the space's Drive pools (030): the agent accepts
  // `screens` with download grants on a re-stitch job and keeps them in its own
  // cache, not in the compressor's library. A capability, not a tool page, for the
  // same reason as the three above: an older agent is told it is too old for Drive
  // pools by the interface, and keeps serving the legacy id lists.
  // Revision 1 (1.2.6) advertised this but its download route dropped screens.
  // Revision 2 preserves them end to end, including ordinary re-stitched downloads.
  teamRestitchSources: 2,
  // 073: a team download is saved without metadata unless the caller sends
  // `metadata: 'keep'`. A capability read from the contract, like the ones above: an
  // older agent saves the original, so the web refuses to send it a clean download of a
  // picture or video and asks for an update instead.
  teamCleanDelivery: 1,
  teamFolderDelivery: 1,
  teamUploadTrim: 1,
  // 071: the agent carries Soty's standard re-stitch pictures (RESTITCH_BUILTIN_SCREENS v1) and
  // renders them for the slots the effective settings mark `builtin`, in place of the
  // compatibility fields the server writes for older agents (no start, the video's own last
  // frame as the end). A capability read from the contract, like the ones above.
  teamRestitchBuiltinScreens: 1,
  // Several re-stitch runs at once, each handing back only what it found itself. Before this
  // an agent kept one slot of findings for all its runs, so two overlapping runs over
  // different videos could each report the other's edges, and the server would have stored
  // them as that video's own. A page hands such an agent one variation at a time, as before;
  // this one is given a few together (see `teamRestitchParallelSupported`).
  teamRestitchParallel: 1,
  // Server-wide power throttle. Deliberately absent from WEB_TOOL_REQUIREMENTS:
  // that map is the set of user-facing *tool pages*, and it is byte-compared
  // against the signed, published stable.json by verify-release.mjs. The power
  // control is not a tool page, so support is detected by reading this contract
  // directly (see powerThrottleSupported in apps/web).
  power: 1,
  // Soty's own load (its process tree's CPU and GPU, the larger shown) on the `machine-load`
  // stream channel, for the header's power button. A capability read from the contract: an
  // older agent publishes no such channel, and the button stays the plain bolt it was.
  // Revision 1 (1.7.2) published the WHOLE computer's load there — a browser's or a game's
  // work shown next to Soty's name — so the interface treats it as absent, not as Soty's.
  machineLoad: 2,
  // Inserts exported from a space (2026-12-12): the agent reads the voiceover as the run's
  // source and each clip the edited timeline plays with its own download ticket, renders on
  // this computer and puts the result back into the space. A capability read from the
  // contract (see `insertsExportSupported`), not a WEB_TOOL_REQUIREMENTS page: an older
  // agent keeps every other page and the inserts page asks it to update.
  // Revision 2: caption frames arrive packed (`packQoi`) and a run may name more clips; the page
  // sends nothing revision 1 could read, so it asks that agent to update instead.
  inserts: 2,
  // Finding the old inserts of a finished video (088, "replace the inserts"): the agent reads
  // the video's frames, shows the page one picture per shot, and measures the places and the
  // burned-in captions with what the page brings back. A capability read from the contract (see
  // `reinsertSupported`): with an older agent that page asks to update, and nothing else changes.
  // Revision 2: captions are learned before the page is asked, and the answer says whether they
  // carry over; revision 1 lost white words without a sign, so it is asked to update.
  reinsert: 2,
  // Blur on inserts: an older agent reads a run without its blur and would show in the file what
  // the person hid, so a montage with a blurred insert is not handed to it (see
  // `insertBlurSupported`); one without blur renders there as before.
  insertBlur: 1,
  // A Studio video saved on this computer is stitched there (`/api/inserts/local/:id/stitch`). An
  // older agent still stitches in a space; only for this computer it is asked to update.
  localStitch: 1
} as const;

export const WEB_TOOL_REQUIREMENTS = {
  compressor: { compressor: 3, imageEmbedding: 2 },
  landingOptimizer: { landingOptimizer: 2 },
  landingPreview: { landingPreview: 2 },
  transcription: { transcription: 6 },
  // `imageEmbedding` as well as its own contract: the screens come from the compressor's
  // image library, so an agent without that library cannot serve this page either.
  //
  // Adding a key here changes the map `scripts/verify-release.mjs` byte-compares against the
  // signed stable.json, so `deploy:web` fails until an agent release publishes it. That is
  // the gate working: the tool ships with an agent release, never ahead of one.
  stitcher: { stitcher: 1, imageEmbedding: 2 },
  // Existing team preview/download/process routes stay compatible with contract 1.
  // Feature-specific callers gate the new landing-render routes on contract 2.
  teamWorkspace: { teamWorkspace: 1 }
} as const;

/**
 * The team workspace contract of the landing render and gallery routes (011). They arrived with
 * contract 2 and did not change in 3, so they are gated on 2 rather than on the current
 * contract: a contract-2 agent keeps rendering Drive landings.
 */
export const TEAM_LANDING_RENDER_CONTRACT = 2;

/**
 * 057: the team workspace contract that reads and writes an R2 space (`space-storage`).
 *
 * Deliberately not a WEB_TOOL_REQUIREMENTS entry. That map is byte-compared against the signed
 * stable.json, so a new key would hold every web-only release until an agent release published
 * it; and the requirement is not a tool page — it is a property of the space a run is in. The
 * web asks it per run (an R2 space) and the server refuses an older protocol on its own
 * (`/process/output/start` answers protocol 2 with AGENT_UPDATE_REQUIRED, the recovery claim of
 * an R2 job needs 3).
 */
export const SPACE_STORAGE_AGENT_CONTRACT = 3;

export function spaceStorageAgentSupported(contracts: Partial<Record<string, number>>): boolean {
  return (contracts.teamWorkspace ?? 0) >= SPACE_STORAGE_AGENT_CONTRACT;
}

export type ToolContractName = keyof typeof AGENT_TOOL_CONTRACTS;
export type ToolContracts = Partial<Record<ToolContractName, number>>;
export type SotyToolId = keyof typeof WEB_TOOL_REQUIREMENTS;
export type ReleasePlatform = 'macos-arm64' | 'macos-x64' | 'windows-x64';

/** Canonical public artifact names for current and authenticated historical releases. */
export function releaseArtifactName(platform: ReleasePlatform, version = PRODUCT_VERSION): string {
  switch (platform) {
    case 'macos-arm64':
      return `Soty-v${version}-macOS-arm64.dmg`;
    case 'macos-x64':
      return `Soty-v${version}-macOS-x64.dmg`;
    case 'windows-x64':
      return `Soty-v${version}-Windows-x64.exe`;
  }
}

export type ReleaseSummaryLanguage = 'en' | 'uk';

export interface ReleaseArtifact {
  url: string;
  sha256: string | null;
}

/**
 * Where a release artifact may be downloaded from — the one origin and repository path every
 * published build has ever used (C11, FR-028).
 *
 * The manifest signature proves who wrote stable.json; it did not constrain what they wrote.
 * A signed manifest naming any https URL was trusted verbatim, so one misused signing key was
 * enough to send every user to an arbitrary download origin. Pinning the origin here makes a
 * key compromise *and* a repository compromise necessary, rather than either one.
 */
export const RELEASE_ARTIFACT_ORIGIN = 'https://github.com';
export const RELEASE_ARTIFACT_PATH_PREFIX = '/Daynero/AffSupport/releases/download/';

const RELEASE_ARTIFACT_SHA256 = /^[0-9a-f]{64}$/;

/**
 * True when an artifact names a pinned download URL and a well-formed sha256.
 *
 * Parsed, not prefix-matched: `https://github.com.evil.example/…`, `https://user@github.com/…`,
 * an explicit port, and a path that climbs out of the release directory with `..` or its
 * encoded form are all refused. The digest must be exactly 64 lowercase hex characters — the
 * shape `sign-release-manifest.mjs` writes and the release gates check.
 */
export function isPinnedReleaseArtifact(
  artifact: unknown
): artifact is ReleaseArtifact & { sha256: string } {
  if (!artifact || typeof artifact !== 'object' || Array.isArray(artifact)) return false;
  const { url, sha256 } = artifact as Partial<ReleaseArtifact>;
  if (typeof sha256 !== 'string' || !RELEASE_ARTIFACT_SHA256.test(sha256)) return false;
  if (typeof url !== 'string' || /[\\\s%]/.test(url)) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.origin !== RELEASE_ARTIFACT_ORIGIN || parsed.username || parsed.password) return false;
  if (parsed.search || parsed.hash) return false;
  // `new URL` resolves dot segments, so the parsed path is compared, and it must also be what
  // was written: a URL that only becomes pinned after normalisation was not written honestly.
  if (!parsed.pathname.startsWith(RELEASE_ARTIFACT_PATH_PREFIX)) return false;
  if (`${parsed.origin}${parsed.pathname}` !== url) return false;
  const rest = parsed.pathname.slice(RELEASE_ARTIFACT_PATH_PREFIX.length).split('/');
  // `<tag>/<file>` and nothing else.
  return (
    rest.length === 2 &&
    rest.every(segment => /^[A-Za-z0-9._+-]+$/.test(segment) && !/^\.+$/.test(segment))
  );
}

/**
 * Public half of the release-manifest signing keypair (ECDSA P-256, SPKI DER,
 * base64). The private key lives only on the release machine
 * (config/keys/release-manifest.private.pem, gitignored); the web client
 * verifies stable.json against this key before trusting any download URL, so
 * whoever controls the hosting alone cannot redirect updates.
 */
export const RELEASE_MANIFEST_PUBLIC_KEY_SPKI_B64 =
  'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEs8USlWYC6IRAqs1oXnraBppaXG4/bN5qk3DGEPblz8UylOwDxtk1U/ROt2mMCA6DbM4ll6A0aP5qDTQvfb7pDg==';

/**
 * Canonical bytes covered by the manifest signature: the manifest without its
 * `signature` field, serialized with deterministically sorted keys so signer
 * and verifier agree regardless of property order.
 */
export function releaseManifestSigningPayload(manifest: object): string {
  const unsigned = { ...(manifest as Record<string, unknown>) };
  delete unsigned.signature;
  return JSON.stringify(sortKeysDeep(unsigned));
}

function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, entry]) => [key, sortKeysDeep(entry)])
    );
  }
  return value;
}

export interface StableReleaseManifest {
  /** Optional on legacy releases; covered by the same canonical manifest signature. */
  nativeUpdates?: Partial<
    Record<'macos-arm64' | 'macos-x64', import('./native-app-updates.js').NativeUpdateDescriptor>
  >;
  /** Revision 2 binds the complete ARM + Intel + Windows distribution. */
  platformSetVersion?: 2;
  schemaVersion: 1;
  channel: 'stable';
  version: string;
  buildNumber: string;
  buildId: string;
  apiVersion: number;
  minimumSupportedVersion: string;
  publishedAt: string;
  /** Short user-facing release copy. Omit it to use the generic maintenance text. */
  summary?: Partial<Record<ReleaseSummaryLanguage, string>>;
  artifacts: Partial<Record<ReleasePlatform, ReleaseArtifact>>;
  toolRequirements: Record<SotyToolId, ToolContracts>;
  /** Base64url ECDSA P-256 (IEEE P1363) signature over releaseManifestSigningPayload(). */
  signature?: string;
}

export function normalizeToolContracts(
  contracts: unknown,
  capabilities: readonly string[] = [],
  apiVersion = 0
): ToolContracts {
  const normalized: ToolContracts = {};
  if (contracts && typeof contracts === 'object' && !Array.isArray(contracts)) {
    for (const name of Object.keys(AGENT_TOOL_CONTRACTS) as ToolContractName[]) {
      const value = (contracts as Record<string, unknown>)[name];
      if (Number.isInteger(value) && Number(value) > 0) normalized[name] = Number(value);
    }
  }
  // API v5 predates explicit contracts but shipped the complete compressor and
  // image-embedding contract. This bridge keeps that published release usable.
  if (apiVersion === 5) {
    normalized.compressor ??= 1;
    normalized.imageEmbedding ??= 1;
  }
  if (capabilities.includes('landing')) normalized.landingOptimizer ??= 1;
  if (capabilities.includes('landing-preview')) normalized.landingPreview ??= 1;
  if (capabilities.includes('transcription')) normalized.transcription ??= 1;
  return normalized;
}

/**
 * Whether this agent can hold a running team operation, rather than only
 * cancel it.
 *
 * Read from the contract directly for the same reason background rendering is:
 * `WEB_TOOL_REQUIREMENTS` is the map of user-facing tool pages, byte-compared
 * against the signed release manifest, and a capability is not a page.
 */
export function imageSelectionSupported(contracts: ToolContracts | null): boolean {
  return (contracts?.imageSelection ?? 0) >= AGENT_TOOL_CONTRACTS.imageSelection;
}

export function teamProcessPauseSupported(contracts: ToolContracts | null): boolean {
  return (contracts?.teamProcessPause ?? 0) >= AGENT_TOOL_CONTRACTS.teamProcessPause;
}

/**
 * Whether the agent can be handed several re-stitch runs at once.
 *
 * A capability read from the contract, like the ones above: an older agent is not told it is
 * out of date, it simply keeps getting its variations one after another.
 */
export function teamRestitchParallelSupported(contracts: ToolContracts | null): boolean {
  return (contracts?.teamRestitchParallel ?? 0) >= AGENT_TOOL_CONTRACTS.teamRestitchParallel;
}

/** Whether the agent can find the old inserts of a finished video (`/api/reinsert/scan`). */
export function reinsertSupported(contracts: ToolContracts | null): boolean {
  return (contracts?.reinsert ?? 0) >= AGENT_TOOL_CONTRACTS.reinsert;
}

/**
 * Whether the agent can render an inserts export from a space (`toolId: 'inserts'`). A
 * capability read from the contract, like the ones above: with an older agent the inserts page
 * asks for an update, and nothing else changes.
 */
export function insertsExportSupported(contracts: ToolContracts | null): boolean {
  return (contracts?.inserts ?? 0) >= AGENT_TOOL_CONTRACTS.inserts;
}

/** Whether the agent blurs inserts. Asked only of a montage that has a blurred one. */
export function insertBlurSupported(contracts: ToolContracts | null): boolean {
  return (contracts?.insertBlur ?? 0) >= AGENT_TOOL_CONTRACTS.insertBlur;
}

/** Whether the agent stitches a Studio video saved on this computer. */
export function localStitchSupported(contracts: ToolContracts | null): boolean {
  return (contracts?.localStitch ?? 0) >= AGENT_TOOL_CONTRACTS.localStitch;
}

/**
 * Whether this agent can make a poster frame for a video the provider has no
 * thumbnail for. Read straight from the contract, like the two capabilities
 * above: it is something the interface asks for, not a tool page.
 */
export function teamPosterFrameSupported(contracts: ToolContracts | null): boolean {
  return (contracts?.teamPosterFrame ?? 0) >= AGENT_TOOL_CONTRACTS.teamPosterFrame;
}

/**
 * Whether this agent can take re-stitch screens from the space's Drive pools (030).
 * Read from the contract directly, like the capabilities above.
 */
export function restitchSourcesSupported(contracts: ToolContracts | null): boolean {
  return (contracts?.teamRestitchSources ?? 0) >= AGENT_TOOL_CONTRACTS.teamRestitchSources;
}

/** Whether this agent renders Soty's standard re-stitch pictures for `builtin` slots (071). */
export function restitchBuiltinScreensSupported(contracts: ToolContracts | null): boolean {
  return (
    (contracts?.teamRestitchBuiltinScreens ?? 0) >= AGENT_TOOL_CONTRACTS.teamRestitchBuiltinScreens
  );
}

/** Whether this agent removes metadata from what it saves for a team download (073). */
export function cleanDeliverySupported(contracts: ToolContracts | null): boolean {
  return (contracts?.teamCleanDelivery ?? 0) >= AGENT_TOOL_CONTRACTS.teamCleanDelivery;
}

export function toolContractCompatible(
  tool: SotyToolId,
  contracts: ToolContracts,
  requirements: Record<SotyToolId, ToolContracts> = WEB_TOOL_REQUIREMENTS
): boolean {
  return Object.entries(requirements[tool]).every(
    ([name, minimum]) => (contracts[name as ToolContractName] ?? 0) >= (minimum ?? 0)
  );
}

export function compareProductVersions(left: string, right: string): -1 | 0 | 1 | null {
  const parse = (value: string) => {
    const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(value);
    return match
      ? { numbers: match.slice(1, 4).map(Number), prerelease: match[4]?.split('.') ?? null }
      : null;
  };
  const a = parse(left);
  const b = parse(right);
  if (!a || !b) return null;
  for (let index = 0; index < 3; index += 1) {
    if (a.numbers[index] < b.numbers[index]) return -1;
    if (a.numbers[index] > b.numbers[index]) return 1;
  }
  if (!a.prerelease && !b.prerelease) return 0;
  if (!a.prerelease) return 1;
  if (!b.prerelease) return -1;
  const length = Math.max(a.prerelease.length, b.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    const x = a.prerelease[index];
    const y = b.prerelease[index];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const xn = /^\d+$/.test(x) ? Number(x) : null;
    const yn = /^\d+$/.test(y) ? Number(y) : null;
    if (xn !== null && yn !== null) return xn < yn ? -1 : 1;
    if (xn !== null) return -1;
    if (yn !== null) return 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

/** Minimum `power` tool contract a web client needs to drive the throttle. */
export const MIN_POWER_CONTRACT = 1;

/**
 * True when the connected agent can honour a power limit. Read directly from
 * the advertised contracts rather than through `toolContractCompatible`, because
 * the power throttle is a server-wide facility, not one of the tool pages in
 * WEB_TOOL_REQUIREMENTS (which is byte-compared against the signed manifest).
 */
export function powerThrottleSupported(contracts: ToolContracts): boolean {
  return (contracts.power ?? 0) >= MIN_POWER_CONTRACT;
}
