import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { Check, X } from 'lucide-react';
import {
  KNOWLEDGE_GROUPS,
  KNOWLEDGE_PLACES,
  knowledgePlace,
  type KnowledgeGroup,
  type KnowledgePlaceId
} from '@video-compressor/shared';
import { analytics } from '../analytics/service';
import { useOptionalAuth } from '../auth/AuthContext';
import { ICON_SIZE, ICON_STROKE } from '../components/icons';
import { Button, Checkbox, IconButton, Modal, Popover, SearchField } from '../components/ui';
import { YouTubePlayer } from '../components/ui/YouTubePlayer';
import { useI18n, type TranslationKey } from '../i18n';
import { isInBuild } from '../lib/feature-flags';
import { navigateTo } from '../lib/navigation';
import { buildTeamRoute, type TeamRouteQuery, type TeamSection } from '../team/routes';
import {
  closeKnowledgeAtlas,
  openKnowledgeAtlas,
  showAtlasPlace,
  type AtlasRequest
} from './atlas';
import { KnowledgeGlyph } from './KnowledgeGlyph';
import {
  formatVideoLength,
  isDismissed,
  isNewVideo,
  markKnowledge,
  watchedToEnd
} from './knowledge-marks';
import { ensureKnowledgeLoaded, useKnowledgeSnapshot } from './knowledge-store';
import './knowledge-surface.css';

/**
 * 094 — what a press on a pin, or the way into the atlas, opens. One lazy chunk: nobody who
 * never presses downloads it.
 *
 * - The popover: the place's name and length, what it is in two sentences, its video (poster
 *   first), «Більше не показувати» for this pin alone, and «Відкрити в Атласі».
 * - The atlas: a reference, not a wall of videos. Contents on the left — search, «Нове» first,
 *   then the product's sections with their places, a quiet tick on what was watched to the
 *   end; on the right the place's article: the path to it, its name, what it is, its video
 *   when there is one, and the places next to it. Every place this build has; an article without a video
 *   is text alone.
 */

/** The places this build has: the landing editor is only in some builds. */
const PLACES = KNOWLEDGE_PLACES.filter(
  place => place.id !== 'landing-editor' || isInBuild('landingEditor')
);

type Translate = ReturnType<typeof useI18n>['t'];

const titleKey = (place: KnowledgePlaceId) => knowledgePlace(place).labelKey as TranslationKey;
const summaryKey = (place: KnowledgePlaceId) =>
  `${knowledgePlace(place).labelKey}Summary` as TranslationKey;
const pathKey = (place: KnowledgePlaceId) =>
  `${knowledgePlace(place).labelKey}Path` as TranslationKey;

const GROUP_KEY: Record<KnowledgeGroup, TranslationKey> = {
  start: 'knowledgeGroupStart',
  space: 'knowledgeGroupSpace',
  launches: 'knowledgeGroupLaunches',
  studio: 'knowledgeGroupStudio',
  team: 'knowledgeGroupTeam',
  tools: 'knowledgeGroupTools',
  help: 'knowledgeGroupHelp'
};

/** Where a place is, as an address — only for places one press can open. */
function placeRoute(place: KnowledgePlaceId, spaceId: string | null): string | null {
  const tools: Partial<Record<KnowledgePlaceId, string>> = {
    compressor: '/compressor',
    transcription: '/transcription',
    stitcher: '/stitcher',
    'landing-optimizer': '/landing-optimizer',
    'landing-preview': '/landing-preview',
    start: '/',
    'two-factor': '/'
  };
  if (tools[place]) return tools[place]!;
  if (!spaceId) return null;
  const inSpace = (section: TeamSection, query: Partial<TeamRouteQuery> = {}) =>
    buildTeamRoute({ spaceId, section, query });
  switch (place) {
    case 'space':
    case 'explorer':
      return inSpace('explorer');
    case 'explorer-trash':
      return inSpace('explorer', { trash: true });
    case 'space-find':
      return inSpace('explorer', { palette: true });
    case 'catalogs':
      return inSpace('explorer', { updater: true });
    case 'space-storage':
      return inSpace('explorer', { storage: true });
    case 'space-history':
      return inSpace('explorer', { history: true });
    case 'tariff':
    case 'settings':
      return inSpace('explorer', { settings: true });
    case 'tasks':
    case 'launches':
    case 'studio':
    case 'accounts':
    case 'members':
      return inSpace(place);
    default:
      return null;
  }
}

function trackStarted(place: KnowledgePlaceId, source: 'popover' | 'atlas') {
  markKnowledge(place, 'opened');
  analytics.track('knowledge_video_started', { feature_identifier: place, source_kind: source });
}

function trackEnded(place: KnowledgePlaceId, source: 'popover' | 'atlas', watchedMs: number) {
  markKnowledge(place, 'completed');
  analytics.track('knowledge_video_completed', {
    feature_identifier: place,
    source_kind: source,
    duration_ms: Math.max(0, Math.round(watchedMs))
  });
}

/* ---- The popover ----------------------------------------------------------------------- */

export interface KnowledgePopoverProps {
  place: KnowledgePlaceId;
  anchor: RefObject<HTMLElement | null>;
  onClose: () => void;
}

export function KnowledgePopover({ place, anchor, onClose }: KnowledgePopoverProps) {
  const { t } = useI18n();
  const snapshot = useKnowledgeSnapshot();
  const video = snapshot.videos.get(place);
  const title = t(titleKey(place));
  const length = formatVideoLength(video?.durationSeconds ?? null);

  // Opening the popover is «seen» for this version of the video: the pin turns quiet.
  useEffect(() => {
    markKnowledge(place, 'opened');
    analytics.track('knowledge_guide_opened', { feature_identifier: place, source_kind: 'mark' });
  }, [place]);

  return (
    <Popover
      open
      onClose={onClose}
      anchor={anchor}
      placement="bottom-start"
      label={t('knowledgeMarkLabel', { place: title })}
      className="kg-popover"
    >
      <div className="kg-popover-head">
        <KnowledgeGlyph size={16} state="seen" />
        <strong className="kg-popover-title">{title}</strong>
        {length && <span className="kg-popover-length">{length}</span>}
        <IconButton size="sm" variant="ghost" title="" label={t('teamClose')} onClick={onClose}>
          <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </IconButton>
      </div>
      <p className="kg-popover-summary">{t(summaryKey(place))}</p>
      {video && (
        <YouTubePlayer
          youtubeId={video.youtubeId}
          title={title}
          playLabel={t('knowledgePlay', { title })}
          fallbackLabel={t('knowledgeOpenOnYouTube')}
          onStarted={() => trackStarted(place, 'popover')}
          onEnded={ms => trackEnded(place, 'popover', ms)}
        />
      )}
      <div className="kg-popover-foot">
        <Checkbox
          size="sm"
          label={t('knowledgeDontShow')}
          checked={isDismissed(snapshot, place)}
          onChange={checked => markKnowledge(place, checked ? 'dismissed' : 'restored')}
        />
        <Button
          size="sm"
          variant="link"
          onClick={() => {
            onClose();
            openKnowledgeAtlas({ place, source: 'popover' });
          }}
        >
          {t('knowledgeOpenInAtlas')}
        </Button>
      </div>
    </Popover>
  );
}

/* ---- The atlas ------------------------------------------------------------------------- */

function matchesSearch(t: Translate, place: KnowledgePlaceId, needle: string): boolean {
  if (!needle) return true;
  const haystack = `${t(titleKey(place))} ${t(pathKey(place))}`.toLocaleLowerCase();
  return haystack.includes(needle);
}

export function KnowledgeAtlas({ request }: { request: AtlasRequest }) {
  const { t } = useI18n();
  const auth = useOptionalAuth();
  const snapshot = useKnowledgeSnapshot();
  const [search, setSearch] = useState('');
  const article = useRef<HTMLElement>(null);
  const userId = auth?.user?.id ?? null;

  // The atlas cannot wait for idle time: it is open, and it draws from the state.
  useEffect(() => {
    if (userId) ensureKnowledgeLoaded(userId, { immediate: true });
  }, [userId]);

  const needle = search.trim().toLocaleLowerCase();
  const fresh = PLACES.filter(
    place => isNewVideo(snapshot, place.id) && matchesSearch(t, place.id, needle)
  );
  const withVideo = PLACES.filter(place => snapshot.videos.has(place.id));
  const watched = withVideo.filter(place => watchedToEnd(snapshot, place.id)).length;
  const selected: KnowledgePlaceId = request.place ?? fresh[0]?.id ?? PLACES[0].id;

  const groups = useMemo(
    () =>
      KNOWLEDGE_GROUPS.map(group => ({
        group,
        places: PLACES.filter(place => place.group === group && matchesSearch(t, place.id, needle))
      })).filter(entry => entry.places.length > 0),
    [needle, t]
  );

  const show = (place: KnowledgePlaceId) => {
    showAtlasPlace(place);
    article.current?.scrollTo?.({ top: 0 });
  };

  const entry = (place: KnowledgePlaceId, prefix: string) => {
    const current = place === selected;
    return (
      <li key={`${prefix}${place}`}>
        <Button
          variant="ghost"
          color="neutral"
          size="sm"
          block
          className="kg-atlas-entry"
          aria-current={current ? 'page' : undefined}
          onClick={() => show(place)}
        >
          <span className="kg-atlas-entry-title">{t(titleKey(place))}</span>
          {isNewVideo(snapshot, place) ? (
            <span className="kg-atlas-new">
              <span className="visually-hidden">{t('knowledgeNew')}</span>
            </span>
          ) : watchedToEnd(snapshot, place) ? (
            <span className="kg-atlas-watched">
              <Check size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
              <span className="visually-hidden">{t('knowledgeWatched')}</span>
            </span>
          ) : null}
        </Button>
      </li>
    );
  };

  return (
    <Modal
      size="lg"
      className="kg-atlas"
      onClose={closeKnowledgeAtlas}
      title={
        <span className="kg-atlas-title">
          <KnowledgeGlyph size={28} />
          {t('knowledgeAtlas')}
          {withVideo.length > 0 && (
            <span className="kg-atlas-count">
              {t('knowledgeWatchedCount', { watched, total: withVideo.length })}
            </span>
          )}
        </span>
      }
      headerAction={
        <IconButton variant="ghost" title="" label={t('teamClose')} onClick={closeKnowledgeAtlas}>
          <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </IconButton>
      }
      initialFocus="#kg-atlas-search"
    >
      <div className="kg-atlas-body">
        <nav className="kg-atlas-contents" aria-label={t('knowledgeContents')}>
          <SearchField
            id="kg-atlas-search"
            className="kg-atlas-search"
            clearLabel={t('knowledgeSearchClear')}
            value={search}
            onChange={setSearch}
            placeholder={t('knowledgeSearch')}
            aria-label={t('knowledgeSearch')}
          />
          {fresh.length > 0 && (
            <section>
              <h3 className="kg-atlas-group">{t('knowledgeNewGroup')}</h3>
              <ul>{fresh.map(place => entry(place.id, 'new:'))}</ul>
            </section>
          )}
          {groups.map(({ group, places }) => (
            <section key={group}>
              <h3 className="kg-atlas-group">{t(GROUP_KEY[group])}</h3>
              <ul>{places.map(place => entry(place.id, ''))}</ul>
            </section>
          ))}
          {fresh.length === 0 && groups.length === 0 && (
            <p className="kg-atlas-empty">{t('knowledgeNothingFound')}</p>
          )}
        </nav>
        <AtlasArticle
          place={selected}
          spaceId={request.spaceId}
          articleRef={article}
          onShow={show}
        />
      </div>
    </Modal>
  );
}

/** How many places «Поруч» offers: the article's neighbours in its section of the contents. */
const NEARBY = 4;

function AtlasArticle({
  place,
  spaceId,
  articleRef,
  onShow
}: {
  place: KnowledgePlaceId;
  spaceId: string | null;
  articleRef: RefObject<HTMLElement | null>;
  onShow: (place: KnowledgePlaceId) => void;
}) {
  const { t } = useI18n();
  const snapshot = useKnowledgeSnapshot();
  const video = snapshot.videos.get(place);
  const title = t(titleKey(place));
  const route = placeRoute(place, spaceId);
  const length = formatVideoLength(video?.durationSeconds ?? null);
  const segments = t(pathKey(place)).split(' → ');
  const path = segments.map((segment, index) => (
    <span
      key={index}
      className={index === segments.length - 1 ? 'kg-atlas-path-current' : undefined}
    >
      {index > 0 && <span aria-hidden="true"> → </span>}
      {segment}
    </span>
  ));
  const nearby = PLACES.filter(
    other => other.group === knowledgePlace(place).group && other.id !== place
  ).slice(0, NEARBY);
  return (
    <article ref={articleRef} className="kg-atlas-article" aria-labelledby="kg-atlas-article-title">
      <p className="kg-atlas-path" aria-label={t('knowledgeWhere')}>
        {route ? (
          <Button
            size="sm"
            variant="link"
            className="kg-atlas-path-link"
            onClick={() => {
              // A place in this space or a tool page: going there leaves the atlas behind.
              if (route.startsWith('/team/')) navigateTo(route);
              else {
                closeKnowledgeAtlas();
                navigateTo(route);
              }
            }}
          >
            {path}
          </Button>
        ) : (
          path
        )}
      </p>
      <h3 id="kg-atlas-article-title" className="kg-atlas-article-title">
        {title}
      </h3>
      <p className="kg-atlas-summary">{t(summaryKey(place))}</p>
      {video && (
        <div className="kg-atlas-video">
          <YouTubePlayer
            youtubeId={video.youtubeId}
            title={title}
            playLabel={t('knowledgePlay', { title })}
            fallbackLabel={t('knowledgeOpenOnYouTube')}
            onStarted={() => trackStarted(place, 'atlas')}
            onEnded={ms => trackEnded(place, 'atlas', ms)}
          />
          <div className="kg-atlas-video-foot">
            {length && (
              <span className="kg-atlas-length">{t('knowledgeVideoMeta', { length })}</span>
            )}
            {/* The way back after «Більше не показувати»: untick, and the pin returns. */}
            <Checkbox
              size="sm"
              label={t('knowledgeDontShow')}
              checked={isDismissed(snapshot, place)}
              onChange={checked => markKnowledge(place, checked ? 'dismissed' : 'restored')}
            />
          </div>
        </div>
      )}
      {nearby.length > 0 && (
        <section className="kg-atlas-nearby" aria-labelledby="kg-atlas-nearby-title">
          <h4 id="kg-atlas-nearby-title" className="kg-atlas-group">
            {t('knowledgeNearby')}
          </h4>
          <ul>
            {nearby.map(other => (
              <li key={other.id}>
                <Button size="sm" variant="outline" onClick={() => onShow(other.id)}>
                  {t(titleKey(other.id))}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </article>
  );
}
