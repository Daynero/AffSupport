import type { HiveCapId } from './caps';
import type { HiveGates } from './gates';
import type { ShowId, SpaceShowId, ToolShowId } from './show/stories';

/**
 * Which shows the page has and where each cell of the wall leads. The shows' own modules are
 * chunks of their own, so only their types are taken from there.
 */
export const HOME_TOOLS: readonly ToolShowId[] = [
  'compress',
  'cover',
  'transcribe',
  'landopt',
  'landview'
];

const HOME_SECTIONS: readonly SpaceShowId[] = [
  'studio',
  'launches',
  'catalogs',
  'landings',
  'files'
];

/** The sections of a space the product itself would show this browser. */
export const homeSections = (gates: HiveGates): readonly SpaceShowId[] =>
  HOME_SECTIONS.filter(
    id => (id !== 'studio' || gates.studio) && (id !== 'landings' || gates.landingEditor)
  );

/** To its own show, or to the one closest in meaning. A cell that is not here leads nowhere. */
const LEADS: Readonly<Record<ShowId, readonly HiveCapId[]>> = {
  compress: ['compress', 'embed', 'finder', 'widget', 'strip', 'queue', 'power'],
  cover: ['cover', 'ending'],
  transcribe: ['transcribe', 'subs'],
  landopt: ['landopt'],
  landview: ['landview'],
  studio: ['inserts', 'montage', 'reinsert'],
  launches: ['launches', 'names', 'multi', 'restitch', 'meta', 'accounts'],
  catalogs: ['catalog', 'quick', 'schedule', 'vswap', 'bulk'],
  landings: ['landedit'],
  files: ['storage', 'tasks', 'members', 'share', 'tags', 'search', 'trash', 'ranks']
};

export const isTool = (id: string): id is ToolShowId => HOME_TOOLS.includes(id as ToolShowId);

/** The show a cell opens, or null when it has none on this page. */
export function destinationOf(cap: HiveCapId, sections: readonly SpaceShowId[]): ShowId | null {
  const found = (Object.keys(LEADS) as ShowId[]).find(id => LEADS[id].includes(cap));
  if (!found) return null;
  return isTool(found) || sections.includes(found) ? found : null;
}
