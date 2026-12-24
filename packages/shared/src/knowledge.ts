/**
 * 094 — video hints and the knowledge hive.
 *
 * A *place* is a section, window, tool or subject with an ordered list of short videos, one
 * action each. The list of places is closed: `knowledge_videos` refers to these ids, the admin
 * page lists exactly these, and the web draws a mark only beside a place it knows. Each place belongs to
 * one group of the hive and names its title by a locale key, so the web's dictionaries stay
 * the only place a title is written.
 */

export const KNOWLEDGE_GROUPS = [
  'start',
  'space',
  'launches',
  'studio',
  'team',
  'tools',
  'help'
] as const;
export type KnowledgeGroup = (typeof KNOWLEDGE_GROUPS)[number];

export interface KnowledgePlace {
  id: string;
  group: KnowledgeGroup;
  /** The web locale key of the place's title (apps/web/src/locales). */
  labelKey: `knowledgePlace${string}`;
}

export const KNOWLEDGE_PLACES = [
  { id: 'start', group: 'start', labelKey: 'knowledgePlaceStart' },
  { id: 'install', group: 'start', labelKey: 'knowledgePlaceInstall' },
  { id: 'finder', group: 'start', labelKey: 'knowledgePlaceFinder' },
  { id: 'power', group: 'start', labelKey: 'knowledgePlacePower' },
  { id: 'space', group: 'space', labelKey: 'knowledgePlaceSpace' },
  { id: 'space-find', group: 'space', labelKey: 'knowledgePlaceSpaceFind' },
  { id: 'explorer', group: 'space', labelKey: 'knowledgePlaceExplorer' },
  { id: 'explorer-actions', group: 'space', labelKey: 'knowledgePlaceExplorerActions' },
  { id: 'explorer-trash', group: 'space', labelKey: 'knowledgePlaceExplorerTrash' },
  { id: 'tasks', group: 'space', labelKey: 'knowledgePlaceTasks' },
  { id: 'space-storage', group: 'space', labelKey: 'knowledgePlaceSpaceStorage' },
  { id: 'space-history', group: 'space', labelKey: 'knowledgePlaceSpaceHistory' },
  { id: 'launches', group: 'launches', labelKey: 'knowledgePlaceLaunches' },
  { id: 'launch-editor', group: 'launches', labelKey: 'knowledgePlaceLaunchEditor' },
  { id: 'launch-names', group: 'launches', labelKey: 'knowledgePlaceLaunchNames' },
  { id: 'quick-launch', group: 'launches', labelKey: 'knowledgePlaceQuickLaunch' },
  { id: 'catalogs', group: 'launches', labelKey: 'knowledgePlaceCatalogs' },
  { id: 'catalog-content', group: 'launches', labelKey: 'knowledgePlaceCatalogContent' },
  { id: 'catalog-swap', group: 'launches', labelKey: 'knowledgePlaceCatalogSwap' },
  { id: 'studio', group: 'studio', labelKey: 'knowledgePlaceStudio' },
  { id: 'studio-inserts', group: 'studio', labelKey: 'knowledgePlaceStudioInserts' },
  { id: 'studio-reinsert', group: 'studio', labelKey: 'knowledgePlaceStudioReinsert' },
  { id: 'studio-export', group: 'studio', labelKey: 'knowledgePlaceStudioExport' },
  { id: 'landing-editor', group: 'studio', labelKey: 'knowledgePlaceLandingEditor' },
  { id: 'accounts', group: 'team', labelKey: 'knowledgePlaceAccounts' },
  { id: 'members', group: 'team', labelKey: 'knowledgePlaceMembers' },
  { id: 'settings', group: 'team', labelKey: 'knowledgePlaceSettings' },
  { id: 'tariff', group: 'team', labelKey: 'knowledgePlaceTariff' },
  { id: 'transcription', group: 'tools', labelKey: 'knowledgePlaceTranscription' },
  { id: 'compressor', group: 'tools', labelKey: 'knowledgePlaceCompressor' },
  { id: 'stitcher', group: 'tools', labelKey: 'knowledgePlaceStitcher' },
  { id: 'landing-optimizer', group: 'tools', labelKey: 'knowledgePlaceLandingOptimizer' },
  { id: 'landing-preview', group: 'tools', labelKey: 'knowledgePlaceLandingPreview' },
  { id: 'two-factor', group: 'tools', labelKey: 'knowledgePlaceTwoFactor' },
  { id: 'trouble', group: 'help', labelKey: 'knowledgePlaceTrouble' },
  { id: 'support', group: 'help', labelKey: 'knowledgePlaceSupport' }
] as const satisfies readonly KnowledgePlace[];

export type KnowledgePlaceId = (typeof KNOWLEDGE_PLACES)[number]['id'];
export type KnowledgePlaceLabelKey = (typeof KNOWLEDGE_PLACES)[number]['labelKey'];

export const KNOWLEDGE_PLACE_IDS: readonly KnowledgePlaceId[] = KNOWLEDGE_PLACES.map(
  place => place.id
);

export function isKnowledgePlace(value: unknown): value is KnowledgePlaceId {
  return typeof value === 'string' && (KNOWLEDGE_PLACE_IDS as readonly string[]).includes(value);
}

export function knowledgePlace(id: KnowledgePlaceId): (typeof KNOWLEDGE_PLACES)[number] {
  return KNOWLEDGE_PLACES.find(place => place.id === id)!;
}

/** A YouTube video id: eleven characters of the URL-safe base64 alphabet. */
const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/u;
const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com'
]);
/** The path forms that carry the id as their second segment. */
const ID_PATHS = new Set(['shorts', 'embed', 'live', 'v', 'e']);

/**
 * The video id in whatever the owner pasted: a watch link, a youtu.be link, a Shorts, embed
 * or live link, or the bare eleven-character id. Anything else — another site, a playlist, a
 * channel, a broken id — is `null`, so the admin page can say "not a YouTube video" beside
 * the field instead of saving something the player cannot open.
 */
export function parseYouTubeId(input: string | null | undefined): string | null {
  const text = (input ?? '').trim();
  if (!text) return null;
  if (YOUTUBE_ID.test(text)) return text;
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//iu.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const host = url.hostname.toLowerCase();
  const segments = url.pathname.split('/').filter(Boolean);
  let candidate: string | null | undefined = null;
  if (host === 'youtu.be' || host === 'www.youtu.be') {
    candidate = segments[0];
  } else if (YOUTUBE_HOSTS.has(host)) {
    if (segments[0] === 'watch') candidate = url.searchParams.get('v');
    else if (segments[0] && ID_PATHS.has(segments[0])) candidate = segments[1];
  }
  return candidate && YOUTUBE_ID.test(candidate) ? candidate : null;
}
