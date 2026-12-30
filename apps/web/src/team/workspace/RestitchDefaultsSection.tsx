/**
 * Owner defaults and each member's optional personal re-stitch settings.
 *
 * Since 071 the section is a picture of the result rather than the stitcher's form: a strip of
 * the finished video — the first frame, the video, the final picture drawn to scale — whose
 * clips open their settings underneath, and whose final picture is lengthened by dragging its
 * edge. There is no operation to choose any more: re-stitching cuts old screens where it finds
 * them and adds screens where there are none (`planStitch`), so it is the one answer a space
 * needs; the manual stitcher keeps its three operations.
 *
 * Since 030 the pictures are sources of the space — files and folders picked from it, on its
 * drive or, for a space on Soty storage (R2), on Soty's own — and the server draws one per slot
 * for every job. A slot that is on and has none
 * of its own uses Soty's standard picture (20261224170000), so re-stitching works before anyone
 * has set anything; it is off only when both slots are. Spaces saved the old way still point at
 * ids of a library; they are told so and asked to pick from the space.
 */

import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useSyncExternalStore } from 'react';
import { Replace } from 'lucide-react';
import type {
  CatalogMaterialItem,
  RestitchSlot,
  RestitchSourceInput,
  RestitchSourcesListing,
  TeamRestitchDefaults,
  ThumbnailSession
} from '@video-compressor/shared';
import { restitchMinutesKey, useI18n } from '../../i18n';
import { useToasts } from '../../components/toast';
import { useTeam } from '../TeamContext';
import { teamErrorMessageFor } from '../errors';
import { useOptionalAgent } from '../../AgentContext';
import { analytics } from '../../analytics/service';
import type { RestitchDefaultsInput, RestitchPoolVideos } from '../../api/team';
import { useRestitchPreparation } from '../restitch/useRestitchPreparation';
import { CatalogFreshnessContext, useCatalogRead } from '../catalog/CatalogFreshness';
import { SettingsSection } from './SettingsSection';
import {
  Alert,
  Button,
  Checkbox,
  PermissionState,
  RestitchTimeline,
  Skeleton,
  spanText,
  type FinalDuration,
  type RestitchTimelineEnd
} from '../../components/ui/index';
import { SaveStateWord, useSaveState } from './SaveStateWord';
import type { RestitchSourcePoolClient } from './RestitchSourcePool';
import { fetchCompressorState } from '../../stitcher/api';
import { transferLegacyRestitchImages } from '../restitch/migrate-legacy';
import { r2ResultPicture, useR2ResultFacts } from '../explorer/r2ResultPictures';
import { useThumbnailSession, type ThumbnailSessionClient } from '../explorer/useThumbnailSession';
import {
  BUILTIN_PICTURES,
  FORM_DEFAULTS,
  builtinSlot,
  durationOf,
  formOf,
  restitchOff,
  withDuration,
  type RestitchForm
} from './restitch/restitch-form';
import { RestitchSlotPanel } from './restitch/RestitchSlotPanel';
import { RestitchFitPicker } from './restitch/RestitchFitPicker';
import { RestitchPrepareCard } from './restitch/RestitchPrepareCard';
import { useRestitchReadinessState } from './restitch/useRestitchReadiness';
import {
  cachedRestitchSettings,
  loadRestitchSettings,
  rememberRestitchSettings,
  restitchSettingsKey
} from './restitch/restitch-settings-cache';
import { useRestitchFolderCovers } from './restitch/useRestitchFolderCovers';
import { useRefusedPictureRetry } from './restitch/useRefusedPictureRetry';
import { useRefusedPools, type RefusedPoolsClient } from './restitch/useRefusedPools';
import { useRestitchLevels, type RestitchLevels } from './restitch/useRestitchLevels';
import { followSpaceRestitch, saveMyRestitchSources } from '../../api/team-restitch-pools';
import { ownLevel, restitchPoolsStore, takenOf } from '../restitch/restitchPools';

export interface RestitchDefaultsClient extends RefusedPoolsClient {
  getRestitchDefaults: (teamId: string) => Promise<TeamRestitchDefaults | null>;
  setRestitchDefaults: (
    teamId: string,
    defaults: RestitchDefaultsInput
  ) => Promise<TeamRestitchDefaults>;
  getMemberRestitchPreference?: (teamId: string) => Promise<{
    ownerId: string;
    sourceUserId: string;
    useOwner: boolean;
    personalConfigured: boolean;
  }>;
  setMemberRestitchUseOwner?: (teamId: string, useOwner: boolean) => Promise<void>;
  setMemberRestitchDefaults?: RestitchDefaultsClient['setRestitchDefaults'];
  /** The pools (030). Absent only in tests of the older surface; the panel then shows no pools. */
  listRestitchSources?: (
    teamId: string,
    scope: 'owner' | 'self'
  ) => Promise<RestitchSourcesListing>;
  /** Videos the pools hold (086); absent or failing, no video count is drawn. */
  restitchPoolVideos?: (teamId: string, scope: 'owner' | 'self') => Promise<RestitchPoolVideos>;
  setRestitchSources?: (
    teamId: string,
    slot: RestitchSlot,
    items: readonly RestitchSourceInput[]
  ) => Promise<RestitchSourcesListing>;
  setMemberRestitchSources?: RestitchDefaultsClient['setRestitchSources'];
  /** Browsing the catalog for the pickers; without it sources can be seen but not added. */
  listMaterials?: RestitchSourcePoolClient['listMaterials'];
  searchCatalog?: RestitchSourcePoolClient['searchCatalog'];
  /** Moving a legacy space's bucket pictures into the space (030, US5); injected by tests. */
  transferLegacyImages?: typeof transferLegacyRestitchImages;
  /** The connected app's library, for naming a legacy space's old pictures; injected by tests. */
  localLibrary?: typeof fetchCompressorState;
  /** The explorer's thumbnails, for the pictures a slot draws from (071); absent in tests. */
  mintThumbnailSession?: (teamId: string) => Promise<ThumbnailSession>;
  thumbnailUrl?: (session: ThumbnailSession, materialId: string) => string;
}

const noop = () => () => {};
const sameForm = (a: RestitchForm, b: RestitchForm) => JSON.stringify(a) === JSON.stringify(b);
const zero = () => 0;
const NO_THUMBNAILS: ThumbnailSessionClient = {
  mintThumbnailSession: () => Promise.reject(new Error('NO_THUMBNAILS')),
  thumbnailUrl: () => ''
};

export function RestitchDefaultsSection({
  teamId,
  client,
  readRow,
  onManageCrew
}: {
  teamId: string;
  client: RestitchDefaultsClient;
  /** Opens the place where the team's files are kept (102), for the head of the team. */
  onManageCrew?: () => void;
  /**
   * The space's own row, as saved (071, `restitch/restitch-row.ts`). The space settings pass it;
   * without it the screen reads the effective settings and rebuilds the switches from their
   * `builtin` marker, which is all a member's personal settings have anyway.
   */
  readRow?: (teamId: string) => Promise<TeamRestitchDefaults | null>;
}) {
  const { t, language } = useI18n();
  const { push } = useToasts();
  const { activeTeam, can, revision: spaceRevision } = useTeam();
  const agent = useOptionalAgent();
  const connected = agent?.connection === 'connected';
  const isOwner = activeTeam?.role === 'owner';
  const editable = isOwner ? can('manage_metadata') : can('view');

  /*
   * What was read for this space last, when this visit is not the first (owner 2026-12-07): the
   * tab draws it at once and refreshes underneath. Without it the tab draws a skeleton, never
   * Soty's out-of-the-box answer dressed as the space's (restitch-settings-cache.ts).
   */
  const cacheKey = restitchSettingsKey(teamId, isOwner);
  const [cached] = useState(() => cachedRestitchSettings(client, cacheKey));
  const [defaults, setDefaults] = useState<TeamRestitchDefaults | null>(cached?.found ?? null);
  const [listing, setListing] = useState<RestitchSourcesListing | null>(cached?.pools ?? null);
  const [form, setForm] = useState<RestitchForm>(() =>
    cached?.found ? formOf(cached.found) : FORM_DEFAULTS
  );
  const [saving, setSaving] = useState(false);
  const saveState = useSaveState();
  // The levels of files (102); null in a space without them, which keeps the panel as it was.
  const { levels, failed: levelsFailed } = useRestitchLevels(teamId, error =>
    push({ tone: 'error', text: teamErrorMessageFor(error, t, activeTeam?.storageBackend) })
  );
  const leveled = Boolean(levels);
  const [settingsRead, setLoaded] = useState(Boolean(cached));
  const loaded = settingsRead && levels !== undefined;
  const [settingsFailed, setLoadFailed] = useState(false);
  const loadFailed = settingsFailed || levelsFailed;
  const [attempt, setAttempt] = useState(0);
  const [useOwner, setUseOwner] = useState(cached?.inherits ?? true);
  /** The form as last read, so a refresh underneath never overwrites what the person changed. */
  const formAsRead = useRef<RestitchForm>(form);
  const [switching, setSwitching] = useState(false);
  const preparation = useRestitchPreparation(teamId);
  const r2 = activeTeam?.storageBackend === 'r2';
  // Preparation on Drive touches the space's drive; without one there is nothing to prepare, and
  // the way forward is the connection panel one section down rather than a button that would
  // fail. A space on Soty storage (R2) keeps its records in the database and needs no connection
  // (owner, 2026-12-04).
  const storageReady = r2 || activeTeam?.connectionState === 'connected';
  // How much of the space is ready now; read again whenever a run settles, and while the card is
  // open whenever the space reports a change — a re-stitch anywhere counts (071).
  const { readiness, settled: readinessSettled } = useRestitchReadinessState(
    teamId,
    storageReady && editable && can('process'),
    preparation.state.phase === 'running'
      ? 'running'
      : `${preparation.state.phase}:${preparation.state.done}`,
    spaceRevision
  );
  const scope: 'owner' | 'self' = isOwner || (useOwner && !leveled) ? 'owner' : 'self';
  // What the end's pool holds in videos. Read quietly: a backend without the call just draws no count.
  const [videos, setVideos] = useState<RestitchPoolVideos | null>(null);
  useEffect(() => {
    if (!loaded || !listing || !client.restitchPoolVideos) return;
    let live = true;
    client
      .restitchPoolVideos(teamId, scope)
      .then(found => live && setVideos(found))
      .catch(() => live && setVideos(null));
    return () => {
      live = false;
    };
  }, [loaded, listing, client, teamId, scope]);
  const poolsEditable = editable && (isOwner || !useOwner || leveled) && !saving;
  // A pool whose every picture Soty on this computer refused gives no video (20261231943000).
  const refusedPools = useRefusedPools(
    teamId,
    scope,
    listing,
    connected,
    client,
    levels
      ? {
          start: takenOf(levels.pools, levels.pools.start, false).total,
          end: takenOf(levels.pools, levels.pools.end, false).total
        }
      : undefined
  );

  /** What this person edits: the space's row when the space's answer is theirs, else their own. */
  const settingsFor = useCallback(
    (spaceAnswer: boolean) =>
      spaceAnswer && readRow ? readRow(teamId) : client.getRestitchDefaults(teamId),
    [client, readRow, teamId]
  );

  const load = useCallback(
    () => loadRestitchSettings(client, teamId, isOwner, readRow),
    [client, teamId, isOwner, readRow]
  );

  /*
   * The pools change under the panel whenever the catalog does — a folder renamed, a picture
   * binned — and the explorer already learns that through the one realtime seam. This panel
   * registers as one more reader of it and re-reads the pools when the catalog says it moved;
   * no timer, no second channel.
   */
  const freshness = useContext(CatalogFreshnessContext);
  const read = useCatalogRead(teamId, Boolean(client.listRestitchSources));
  const revision = useSyncExternalStore(freshness?.subscribe ?? noop, freshness?.snapshot ?? zero);
  useEffect(() => {
    let active = true;
    const reading = read();
    void load()
      .then(({ found, inherits, pools }) => {
        if (!active) return;
        setDefaults(found);
        setUseOwner(inherits);
        setListing(pools);
        const next = formOf(found);
        const previous = formAsRead.current;
        formAsRead.current = next;
        // A refresh under a form the person already changed keeps their change.
        setForm(current => (sameForm(current, previous) ? next : current));
        setLoadFailed(false);
        setLoaded(true);
        reading.succeed();
      })
      .catch(() => {
        reading.fail();
        // What is on screen from the last visit stays; a first visit says it could not read.
        if (active) setLoadFailed(true);
      });
    return () => {
      active = false;
    };
  }, [load, read, attempt]);

  // Whatever this tab now shows is what the next visit starts from.
  useEffect(() => {
    if (!loaded) return;
    rememberRestitchSettings(client, cacheKey, {
      found: defaults,
      inherits: useOwner,
      pools: listing
    });
  }, [client, cacheKey, loaded, defaults, useOwner, listing]);

  const refreshing = useRef(false);
  useEffect(() => {
    if (!freshness || !loaded || !client.listRestitchSources || freshness.isFresh(teamId)) return;
    if (refreshing.current) return;
    refreshing.current = true;
    const reading = read();
    client
      .listRestitchSources(teamId, scope)
      .then(pools => {
        setListing(pools);
        reading.succeed();
        if (leveled) void restitchPoolsStore.refresh(teamId);
      })
      .catch(() => reading.fail())
      .finally(() => {
        refreshing.current = false;
      });
  }, [revision, freshness, loaded, client, teamId, scope, read, leveled]);

  const changePool = async (slot: RestitchSlot, items: RestitchSourceInput[]) => {
    const write = leveled
      ? saveMyRestitchSources
      : isOwner
        ? client.setRestitchSources
        : client.setMemberRestitchSources;
    if (!write) return;
    setSaving(true);
    saveState.setState('saving');
    try {
      setListing(await write(teamId, slot, items));
      if (leveled) void restitchPoolsStore.refresh(teamId);
      // The first pool a space gets also makes its settings row; the panel learns that here.
      if (!defaults) setDefaults(await client.getRestitchDefaults(teamId));
      analytics.track('setting_changed', {
        setting_name: 'team_restitch_sources',
        setting_value: slot,
        file_count: items.length
      });
      saveState.setState('saved');
    } catch (error) {
      saveState.setState('failed');
      push({ tone: 'error', text: teamErrorMessageFor(error, t, activeTeam?.storageBackend) });
    } finally {
      setSaving(false);
    }
  };

  const save = async () => {
    setSaving(true);
    saveState.setState('saving');
    try {
      const chosen: RestitchDefaultsInput = {
        // Always: it cuts old screens where there are some and adds screens where there are
        // none (071, R1). A row saved with another operation is rewritten here, not behind
        // anybody's back.
        operation: 'restitch',
        ...form,
        // Where the pictures come from is the pools, never a list of ids (030).
        startImageIds: [],
        endImageIds: [],
        sourceMode: 'drive'
      };
      const stored = await (isOwner
        ? client.setRestitchDefaults(teamId, chosen)
        : client.setMemberRestitchDefaults!(teamId, chosen));
      setDefaults(stored);
      if (leveled) void restitchPoolsStore.refresh(teamId);
      if (client.listRestitchSources) setListing(await client.listRestitchSources(teamId, scope));
      // Which operation a space settles on, and how many pictures it draws from — no ids, no
      // names, nothing about the space itself.
      analytics.track('setting_changed', {
        setting_name: 'team_restitch_defaults',
        setting_value: stored.operation,
        file_count: listing
          ? listing.pools.start.eligibleCount + listing.pools.end.eligibleCount
          : 0
      });
      // Said on the panel's title line, as every settings panel says it (070, T052): a
      // toast for a kept value was the one panel that announced success out of place.
      saveState.setState('saved');
    } catch (error) {
      saveState.setState('failed');
      push({ tone: 'error', text: teamErrorMessageFor(error, t, activeTeam?.storageBackend) });
    } finally {
      setSaving(false);
    }
  };

  const toggleOwner = async (checked: boolean) => {
    const follow = leveled ? followSpaceRestitch : client.setMemberRestitchUseOwner;
    if (!follow) return;
    setSwitching(true);
    try {
      await follow(teamId, checked);
      if (leveled) void restitchPoolsStore.refresh(teamId);
      setUseOwner(checked);
      const effective = await settingsFor(checked);
      setDefaults(effective);
      setForm(formOf(effective));
      if (client.listRestitchSources) {
        setListing(
          await client.listRestitchSources(teamId, checked && !leveled ? 'owner' : 'self')
        );
      }
    } catch (error) {
      push({ tone: 'error', text: teamErrorMessageFor(error, t, activeTeam?.storageBackend) });
    } finally {
      setSwitching(false);
    }
  };

  const poolClient = useMemo<RestitchSourcePoolClient | undefined>(
    () =>
      client.listMaterials
        ? { listMaterials: client.listMaterials, searchCatalog: client.searchCatalog }
        : undefined,
    [client.listMaterials, client.searchCatalog]
  );

  /*
   * Thumbnails come from the explorer's one session per space, so the pictures a slot draws
   * from are seen, not only counted. Without a session the tiles keep their glyphs.
   */
  const thumbnails = useMemo<ThumbnailSessionClient | null>(
    () =>
      client.mintThumbnailSession && client.thumbnailUrl
        ? { mintThumbnailSession: client.mintThumbnailSession, thumbnailUrl: client.thumbnailUrl }
        : null,
    [client.mintThumbnailSession, client.thumbnailUrl]
  );
  const session = useThumbnailSession({
    teamId,
    client: thumbnails ?? NO_THUMBNAILS,
    enabled: Boolean(thumbnails && listing)
  });
  /*
   * A folder's face is its first picture (owner 2026-12-07): the folder is listed the way the
   * explorer lists it, and the picture shown is the explorer's thumbnail of it — never the file.
   */
  const folderCovers = useRestitchFolderCovers(
    teamId,
    listing,
    thumbnails ? client.listMaterials : undefined,
    client
  );
  // An R2 file's tile is asked for by its content, which a settings page opened cold does not
  // know yet: read it once for the pools' files, as the explorer's search does (086 — a video
  // of the end showed an empty tile until the explorer had been visited).
  const poolFileIds = [
    ...new Set([
      ...(['start', 'end'] as const).flatMap(slot =>
        (listing?.pools[slot].sources ?? []).flatMap(source =>
          source.kind === 'file' && source.materialId ? [source.materialId] : []
        )
      ),
      // A folder's face is its first picture: that picture needs its content too.
      ...[...(folderCovers?.values() ?? [])].flatMap(pictures => pictures?.slice(0, 3) ?? [])
    ])
  ].join(',');
  const poolFiles = useMemo(
    () =>
      poolFileIds
        ? poolFileIds
            .split(',')
            .map(id => ({ id, kind: 'file', category: 'image' }) as CatalogMaterialItem)
        : [],
    [poolFileIds]
  );
  const factsRead = useR2ResultFacts(session ? teamId : null, poolFiles);
  // A refused picture is asked for once more under the current grant (see the hook).
  const pictureRetry = useRefusedPictureRetry(teamId);
  const { track: trackPicture, revision: pictureRevision } = pictureRetry;
  const thumbnailFor = useCallback(
    (materialId: string) => {
      void pictureRevision; // a new revision means: build the address again
      void factsRead; // so does content that has just become known
      const url =
        session && thumbnails
          ? (thumbnails.thumbnailUrl(session, materialId) ??
            // R2: a folder read knows the content, not whether the tile is made; ask by address.
            r2ResultPicture(session, {
              id: materialId,
              kind: 'file',
              category: 'image'
            } as CatalogMaterialItem))
          : null;
      trackPicture(materialId, url);
      return url;
    },
    // `factsRead` changes once content is known, so the tiles are asked for again.
    [session, thumbnails, factsRead, trackPicture, pictureRevision]
  );

  /** A folder's first picture with a face; undefined while that is still being found out. */
  const folderCoverFor = useCallback(
    (folderId: string): string | null | undefined => {
      const pictures = folderCovers?.get(folderId);
      if (pictures === undefined) return folderCovers ? undefined : null;
      if (pictures.length === 0) return null;
      if (!session) return undefined;
      for (const pictureId of pictures) {
        const url = thumbnailFor(pictureId);
        if (url) return url;
      }
      return null;
    },
    [folderCovers, session, thumbnailFor]
  );

  /**
   * What a clip shows: the face of its first own source — a picture, or a folder's first
   * picture — or Soty's when it has none; `pending` while that face is on its way.
   */
  const clipOf = (slot: RestitchSlot) => {
    const enabled = slot === 'start' ? form.startEnabled : form.endEnabled;
    const pool = listing?.pools[slot] ?? null;
    if (levels) return levelClip(levels, slot, enabled, slot === 'end' && form.endKind === 'video');
    const builtin = builtinSlot(enabled, pool);
    let image: string | null = builtin ? BUILTIN_PICTURES[slot] : null;
    let pending = false;
    if (!builtin && thumbnails) {
      const videoEnd = slot === 'end' && form.endKind === 'video';
      for (const source of pool?.sources ?? []) {
        if (!source.materialId) continue;
        // A video end shows one of its videos (086); a picture slot, one of its pictures.
        if (videoEnd) {
          if (source.kind !== 'file' || !videos?.sources[source.materialId]) continue;
        } else if (source.availability !== 'available') continue;
        const face =
          source.kind === 'file'
            ? session
              ? thumbnailFor(source.materialId)
              : undefined
            : folderCoverFor(source.materialId);
        if (face === undefined) {
          pending = true;
          break;
        }
        if (face) {
          image = face;
          break;
        }
      }
    }
    // A video end counts its videos, as the pool below it does (086).
    const count =
      slot === 'end' && form.endKind === 'video'
        ? (videos?.count ?? 0)
        : (pool?.eligibleCount ?? 0);
    return { enabled, image, pending, count, builtin };
  };
  /** The same with levels (102): all that is taken is counted, and the first of it shows its face. */
  const levelClip = (
    { pools, sharedFiles, tile }: RestitchLevels,
    slot: RestitchSlot,
    enabled: boolean,
    videoEnd: boolean
  ) => {
    const taken = takenOf(pools, pools[slot], videoEnd);
    const clip = { enabled, count: taken.total, builtin: enabled && taken.total === 0 };
    const [first] = taken.levels;
    if (!first)
      return { ...clip, image: clip.builtin ? BUILTIN_PICTURES[slot] : null, pending: false };
    if (first.level !== ownLevel(pools)) {
      const read = sharedFiles(slot, first.level);
      const face = read?.files.find(file => !file.off && (file.kind === 'video') === videoEnd);
      return { ...clip, image: face ? tile(face) : null, pending: !read };
    }
    const faces = (listing?.pools[slot].sources ?? []).flatMap(({ materialId, kind }) => {
      if (!materialId) return [];
      const holdsVideo = Boolean(videos?.sources[materialId]);
      if (kind === 'folder') return videoEnd ? [] : [folderCoverFor(materialId)];
      return holdsVideo === videoEnd ? [thumbnailFor(materialId)] : [];
    });
    return {
      ...clip,
      image: faces.find(Boolean) ?? null,
      pending: faces.includes(undefined)
    };
  };
  const startClip = clipOf('start');
  const endClip = clipOf('end');
  const duration = durationOf(form);

  const lengthOf = (value: FinalDuration) => t('teamRestitchMinutes', { span: spanText(value) });
  const startLength =
    form.startDurationMode === 'one-frame'
      ? t('teamRestitchOneFrame')
      : t('teamRestitchMs', { ms: form.customStartDurationMs });
  const summary = [
    form.startEnabled ? t('teamRestitchSumPicture', { length: startLength }) : null,
    t('teamRestitchSumVideo'),
    form.endEnabled
      ? t(form.endKind === 'video' ? 'teamRestitchSumTailVideo' : 'teamRestitchSumPicture', {
          length: lengthOf(duration)
        })
      : null
  ]
    .filter(Boolean)
    .join(' + ');

  const legacy = listing?.sourceMode === 'legacy' && listing.legacyImageCount > 0;
  const poolsRef = useRef<HTMLDivElement>(null);

  /*
   * A legacy space names ids of one computer's library. When that computer is this one, the
   * names are worth more than the count; when it is not, the count is all there is to say.
   */
  const [legacyNames, setLegacyNames] = useState<string[]>([]);
  useEffect(() => {
    if (!legacy || !connected || !defaults) {
      setLegacyNames([]);
      return;
    }
    let active = true;
    void (client.localLibrary ?? fetchCompressorState)()
      .then(state => {
        if (!active) return;
        const ids = new Set([...defaults.startImageIds, ...defaults.endImageIds]);
        const library = state.settings.imageEmbedding;
        setLegacyNames(
          [...library.startImages, ...library.endImages]
            .filter(asset => ids.has(asset.id))
            .map(asset => asset.fileName)
        );
      })
      .catch(() => {
        if (active) setLegacyNames([]);
      });
    return () => {
      active = false;
    };
  }, [legacy, connected, defaults, client.localLibrary]);

  const [transferring, setTransferring] = useState<{ done: number; total: number } | null>(null);
  const transferLegacy = async () => {
    if (!defaults || !isOwner) return;
    setTransferring({
      done: 0,
      total: defaults.startImageIds.length + defaults.endImageIds.length
    });
    try {
      const report = await (client.transferLegacyImages ?? transferLegacyRestitchImages)(
        teamId,
        defaults,
        (done, total) => setTransferring({ done, total })
      );
      setDefaults(await client.getRestitchDefaults(teamId));
      if (client.listRestitchSources) setListing(await client.listRestitchSources(teamId, scope));
      push({
        tone: report.missing > 0 ? 'error' : 'success',
        text: t('teamRestitchLegacyTransferred', { moved: report.moved, missing: report.missing })
      });
    } catch (error) {
      push({ tone: 'error', text: teamErrorMessageFor(error, t, activeTeam?.storageBackend) });
    } finally {
      setTransferring(null);
    }
  };

  // A member who inherits reads the owner's answer; nobody else can change it from here.
  const inherits = !isOwner && useOwner;
  const formEditable = editable && !inherits && !saving;
  const off = restitchOff(form);
  // A row saved with "stitch" or "remove the stitching" before 071; saving rewrites it.
  const oldOperation =
    defaults && defaults.operation !== 'restitch' && !inherits && editable
      ? defaults.operation
      : null;
  const changeDuration = (next: FinalDuration) => setForm(current => withDuration(current, next));
  // A face still on its way leaves the frames empty rather than show Soty's in its place.
  const fitPicture = !loaded
    ? null
    : (startClip.image ??
      endClip.image ??
      (startClip.pending || endClip.pending
        ? null
        : BUILTIN_PICTURES[startClip.enabled ? 'start' : 'end']));

  return (
    <SettingsSection
      icon={Replace}
      titleId="team-restitch-settings-title"
      title={t('teamRestitchSection')}
      className="team-restitch-defaults"
      aside={inherits ? undefined : <SaveStateWord state={saveState.state} />}
    >
      {/* A first visit that could not read the settings says so, and shows no guess at them. */}
      {!loaded && loadFailed && (
        <Alert className="team-inline-note" color="error" variant="soft" role="alert">
          {t('teamRestitchLoadFailed')}
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setAttempt(value => value + 1);
              if (levelsFailed) void restitchPoolsStore.refresh(teamId);
            }}
          >
            {t('teamRestitchLoadRetry')}
          </Button>
        </Alert>
      )}

      {!isOwner && loaded && (
        <Checkbox
          checked={useOwner}
          disabled={switching || !loaded}
          onChange={checked => void toggleOwner(checked)}
          label={t('teamRestitchUseOwner')}
        />
      )}

      {/* Read rather than hidden: a member who cannot change this can still see what the
          space does, which is what they need in order to ask for it to change. */}
      {!editable && (
        <PermissionState className="team-inline-note" message={t('teamRestitchReadOnly')} />
      )}

      {legacy && (
        <Alert className="team-inline-note" color="warning" variant="soft" role="status">
          {t('teamRestitchLegacyBanner', { count: listing.legacyImageCount })}
          {legacyNames.length > 0 &&
            ` ${t('teamRestitchLegacyNames', { names: legacyNames.join(', ') })}`}
          {editable && (
            <Button
              type="button"
              variant="ghost"
              onClick={() => poolsRef.current?.scrollIntoView({ block: 'start' })}
            >
              {t('teamRestitchLegacyRepick')}
            </Button>
          )}
          {/* The owner alone may move them: the bucket is read as the member who published
              them, and the pool the folder joins is the space's. */}
          {isOwner && editable && (
            <Button
              type="button"
              variant="secondary"
              loading={transferring !== null}
              disabled={saving}
              onClick={() => void transferLegacy()}
            >
              {transferring
                ? t('teamRestitchLegacyTransferring', transferring)
                : t('teamRestitchLegacyTransfer')}
            </Button>
          )}
        </Alert>
      )}

      {oldOperation && (
        <Alert className="team-inline-note" color="info" variant="soft" role="status">
          {t('teamRestitchOldOperation', {
            mode: t(oldOperation === 'stitch' ? 'stitcherOpStitch' : 'stitcherOpUnstitch')
          })}
        </Alert>
      )}

      {/* The one state in which nothing happens, said as a state with its consequence. */}
      {loaded && off && (
        <Alert className="team-inline-note" color="warning" variant="soft" role="status">
          {t('teamRestitchOffAlert')}
        </Alert>
      )}

      <div className="team-restitch-stage" ref={poolsRef}>
        <RestitchTimeline
          start={startClip}
          end={endClip}
          duration={duration}
          onDurationChange={changeDuration}
          onToggle={(end: RestitchTimelineEnd, enabled: boolean) =>
            setForm(current =>
              end === 'start'
                ? { ...current, startEnabled: enabled }
                : { ...current, endEnabled: enabled }
            )
          }
          disabled={!formEditable}
          loading={!loaded}
          labels={{
            loading: t('teamRestitchLoading'),
            start: t('teamRestitchPartStart'),
            startLength,
            video: t('teamRestitchPartVideo'),
            videoLength: t('teamRestitchVideoAsIs'),
            end: t('teamRestitchPartEnd'),
            endLength:
              duration.low === duration.high
                ? lengthOf(duration)
                : t('teamRestitchMinutesRandom', { span: spanText(duration) }),
            off: t('teamRestitchOff'),
            builtin: t('teamRestitchBuiltinShort'),
            random: count => t('teamRestitchRandomPick', { count }),
            axisBreak: t('teamRestitchAxisBreak'),
            videoNote: t('teamRestitchVideoExplain'),
            toggle: (end, enabled) =>
              t(
                end === 'start'
                  ? enabled
                    ? 'teamRestitchStartTurnOff'
                    : 'teamRestitchStartTurnOn'
                  : enabled
                    ? 'teamRestitchEndTurnOff'
                    : 'teamRestitchEndTurnOn'
              ),
            sliderLow: t('teamRestitchSliderLow'),
            sliderHigh: t('teamRestitchSliderHigh'),
            valueText: value =>
              value.low === value.high
                ? t(restitchMinutesKey(language, value.high), { span: value.high })
                : t('teamRestitchValueRandom', { span: spanText(value) }),
            unit: t('launchesMinutesShort')
          }}
        />
        {loaded ? (
          <p className="team-restitch-summary" aria-live="polite">
            {t('teamRestitchSummary', { parts: summary })}
          </p>
        ) : (
          <Skeleton className="team-restitch-summary-pending" shape="text" />
        )}
      </div>

      {/* Both ends side by side, each under its own name and the same switch as on the strip:
          nothing to open, nothing to remember about which one is being edited. */}
      <div className="team-restitch-slots">
        {(['start', 'end'] as const).map(slot => (
          <RestitchSlotPanel
            key={slot}
            teamId={teamId}
            slot={slot}
            form={form}
            onForm={setForm}
            formEditable={formEditable}
            pool={listing?.pools[slot] ?? null}
            poolsEditable={poolsEditable}
            poolClient={poolClient}
            onPoolChange={(changed, items) => void changePool(changed, items)}
            thumbnailFor={thumbnails ? thumbnailFor : undefined}
            folderCoverFor={folderCovers ? folderCoverFor : undefined}
            storage={activeTeam?.storageBackend}
            allRefused={refusedPools.has(slot)}
            videos={slot === 'end' ? videos : null}
            loading={!loaded}
            levels={levels}
            onOwnSettings={inherits && !switching ? () => void toggleOwner(false) : undefined}
            onManageCrew={
              levels?.pools.manages && levels.pools.home === teamId ? onManageCrew : undefined
            }
          />
        ))}
      </div>

      <RestitchFitPicker
        value={loaded ? form.fitMode : null}
        picture={fitPicture}
        disabled={!formEditable || !loaded}
        onChange={fitMode => setForm(current => ({ ...current, fitMode }))}
      />

      {editable && !inherits && (
        <div className="settings-section-actions">
          <Button
            type="button"
            color="success"
            loading={saving}
            disabled={!loaded}
            onClick={() => void save()}
          >
            {t('teamRestitchSave')}
          </Button>
        </div>
      )}

      {editable && can('process') && (
        <RestitchPrepareCard
          state={preparation.state}
          readiness={readiness}
          connected={connected}
          storageReady={storageReady}
          off={off}
          pending={!loaded || !readinessSettled}
          onStart={() => void preparation.prepare()}
          onPause={() => void preparation.cancel()}
        />
      )}
    </SettingsSection>
  );
}
