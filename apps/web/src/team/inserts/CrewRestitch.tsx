/**
 * «Зашивка команди» (102): the pictures and videos every space of the team may begin and end its
 * videos with. Kept in the settings of the head space by whoever keeps its inserts; a space that has
 * files of its own takes them only if it wants to.
 */

import '../../styles/restitch-levels.lazy.css';
import { useId, useMemo, useRef, useState } from 'react';
import { Replace } from 'lucide-react';
import type {
  RestitchSlot,
  RestitchSourceInput,
  RestitchSourcesListing
} from '@video-compressor/shared';
import { analytics } from '../../analytics/service';
import { readCrewRestitchSources, saveCrewRestitchSources } from '../../api/team-restitch-pools';
import { TeamApiError } from '../../api/team';
import { ErrorState, Skeleton } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { teamErrorMessageFor } from '../errors';
import { restitchPoolsStore } from '../restitch/restitchPools';
import { RestitchSourcePool, type RestitchSourcePoolClient } from '../workspace/RestitchSourcePool';
import { sortableTiles } from '../workspace/restitch/SortableTiles';
import { useRestitchTiles, type RestitchTilesClient } from '../workspace/restitch/useRestitchTiles';
import { SaveStateWord, useSaveState } from '../workspace/SaveStateWord';
import { SettingsSection } from '../workspace/SettingsSection';
import { createSpaceStore } from './spaceStore';

export type CrewRestitchClient = RestitchTilesClient & Partial<RestitchSourcePoolClient>;

const crewRestitchStore = createSpaceStore(async (home: string) => {
  try {
    return await readCrewRestitchSources(home);
  } catch (error) {
    // A space that joined another team, or a Drive one, has no files to keep here.
    if (error instanceof TeamApiError && !error.retryable) return null;
    throw error;
  }
});

const idOf = (item: RestitchSourceInput) => ('materialId' in item ? item.materialId : null);
const NOTHING_COMING: Record<RestitchSlot, RestitchSourceInput[]> = { start: [], end: [] };

/**
 * One change after another. What was pressed is shown at once: the files that stay, in the order
 * asked for; the ones just picked come with the answer, and go along with whatever is pressed before.
 */
function useCrewRestitchChanges(home: string) {
  const saveState = useSaveState();
  const [refused, setRefused] = useState<unknown>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const coming = useRef(NOTHING_COMING);
  const turn = useRef(0);
  const change = (slot: RestitchSlot, items: readonly RestitchSourceInput[]) => {
    const now = crewRestitchStore.peek(home);
    if (!now) return;
    const mine = ++turn.current;
    const known = new Map(now.pools[slot].sources.map(source => [source.materialId, source]));
    const picked = items.filter(item => !known.has(idOf(item)));
    coming.current = { ...coming.current, [slot]: [...coming.current[slot], ...picked] };
    const wanted = [...items.filter(item => known.has(idOf(item))), ...coming.current[slot]];
    const sources = items.flatMap(item => known.get(idOf(item)) ?? []);
    crewRestitchStore.accept(home, {
      ...now,
      pools: { ...now.pools, [slot]: { ...now.pools[slot], sources } }
    });
    setRefused(null);
    queue.current = queue.current.then(() =>
      saveState.track(async () => {
        try {
          const answer = await saveCrewRestitchSources(home, slot, wanted);
          if (mine === turn.current) {
            coming.current = NOTHING_COMING;
            crewRestitchStore.accept(home, answer);
          }
          void restitchPoolsStore.refresh(home);
          analytics.track('setting_changed', {
            setting_name: 'crew_restitch_sources',
            setting_value: slot,
            file_count: wanted.length
          });
        } catch (error) {
          setRefused(error);
          if (mine === turn.current) {
            coming.current = NOTHING_COMING;
            void crewRestitchStore.refresh(home);
          }
          throw error;
        }
      })
    );
  };
  return { change, refused, saved: saveState.state };
}

export function CrewRestitch({ home, client }: { home: string; client: CrewRestitchClient }) {
  const { t } = useI18n();
  const titleId = useId();
  const { value: files, error: unread } = crewRestitchStore.use(home);
  const { change, refused, saved } = useCrewRestitchChanges(home);
  const pools = files?.pools;
  const listing = useMemo(() => (pools ? ({ pools } as RestitchSourcesListing) : null), [pools]);
  const { thumbnailFor, folderCoverFor } = useRestitchTiles(home, listing, client);
  const { listMaterials, searchCatalog } = client;
  const picker = useMemo<RestitchSourcePoolClient | undefined>(
    () => (listMaterials ? { listMaterials, searchCatalog } : undefined),
    [listMaterials, searchCatalog]
  );

  if (files === null) return null;
  return (
    <SettingsSection
      icon={Replace}
      titleId={titleId}
      title={t('crewRestitch')}
      aside={<SaveStateWord state={saved} />}
    >
      {!files && unread ? (
        <ErrorState
          message={teamErrorMessageFor(unread, t)}
          retryLabel={t('retry')}
          onRetry={() => void crewRestitchStore.refresh(home)}
        />
      ) : !files ? (
        <Skeleton shape="tile" count={2} label={t('crewRestitch')} />
      ) : (
        <>
          <div className="crew-restitch">
            {(['start', 'end'] as const).map(slot => {
              const { sources, eligibleCount: images } = files.pools[slot];
              const videos = slot === 'end' ? files.videos.count : 0;
              const counted = images
                ? t(videos ? 'crewRestitchCountVideos' : 'crewRestitchCount', { images, videos })
                : videos
                  ? t('crewRestitchVideos', { videos })
                  : null;
              const name = t(slot === 'start' ? 'teamRestitchPartStart' : 'teamRestitchPartEnd');
              return (
                <section key={slot} className="crew-restitch-part" aria-label={name}>
                  <div className="crew-restitch-head">
                    <h3>{name}</h3>
                    {sources.length > 0 && counted && (
                      <p className="crew-restitch-count" role="status">
                        {counted}
                      </p>
                    )}
                  </div>
                  <RestitchSourcePool
                    teamId={home}
                    slot={slot}
                    pool={files.pools[slot]}
                    editable
                    client={picker}
                    onChange={change}
                    thumbnailFor={thumbnailFor}
                    folderCoverFor={folderCoverFor}
                    storage="r2"
                    videos={slot === 'end' ? files.videos : null}
                    counted={false}
                    arrange={sortableTiles}
                  />
                </section>
              );
            })}
          </div>
          {refused !== null && (
            <p className="team-inserts-error" role="alert">
              {teamErrorMessageFor(refused, t)}
            </p>
          )}
          {files.spaces > 1 && (
            <p className="crew-restitch-taking">
              {t('crewRestitchTaking', { taking: files.taking, spaces: files.spaces })}
            </p>
          )}
        </>
      )}
    </SettingsSection>
  );
}
