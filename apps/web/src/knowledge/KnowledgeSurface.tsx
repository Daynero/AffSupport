import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { Check, Play, X } from 'lucide-react';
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
import {
  Button,
  Checkbox,
  IconButton,
  LoadingState,
  Modal,
  Popover,
  SearchField
} from '../components/ui';
import { YouTubePlayer } from '../components/ui/YouTubePlayer';
import { paidAccessState } from '../credits/access';
import { RewardStage } from '../credits/reward-scene';
import type { Language } from '../i18n';
import { isInBuild } from '../lib/feature-flags';
import { KNOWLEDGE_TARIFF_ENABLED } from '../lib/knowledge-flag';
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
import {
  lessonOf,
  loadKnowledgeList,
  useKnowledgeList,
  type KnowledgeLesson
} from './knowledge-list';
import { useWords } from './knowledge-names';
import { ensureKnowledgeLoaded, useKnowledgeSnapshot } from './knowledge-store';
import { knowledgeWords, type KnowledgeWord } from './knowledge-words';
import { LessonReward, RewardLeft, RewardMore } from './RewardBadge';
import { useWatching } from './useWatching';
import './knowledge-surface.css';

/**
 * 094 — what a press on a pin, or the way into the atlas, opens. One lazy chunk: nobody who
 * never presses downloads it.
 *
 * - The popover: the place's name and length, what it is in two sentences, one video (poster
 *   first) — the first of the place this person has not watched — «Більше не показувати» for this
 *   pin alone, and the way to the article: «Усі 5 відео», or «Відкрити в Атласі» for one.
 * - The atlas: a reference, not a wall of videos. Contents on the left — search, «Нове» first,
 *   then the product's sections with their places, a quiet tick on what was watched to the
 *   end; on the right the place's article: the path to it, its name, what it is, the player with
 *   the list of its videos under it, one action each, and the places next to it. One video has no
 *   list; an article without a video is text alone.
 * - Whoever is shown чарунки sees what each video pays, in both; the database counts what was
 *   played, and only its answer ticks a video or pays (`useWatching.ts`, `RewardBadge.tsx`).
 */

/** The places this build has: the landing editor is only in some builds, the plan waits for payments. */
const PLACES = KNOWLEDGE_PLACES.filter(
  place =>
    (place.id !== 'landing-editor' || isInBuild('landingEditor')) &&
    (place.id !== 'tariff' || KNOWLEDGE_TARIFF_ENABLED)
);

const useKnowledgeWords = () => useWords(knowledgeWords);
type Translate = ReturnType<typeof useKnowledgeWords>['t'];

const titleKey = (place: KnowledgePlaceId) => knowledgePlace(place).labelKey as KnowledgeWord;
const summaryKey = (place: KnowledgePlaceId) =>
  `${knowledgePlace(place).labelKey}Summary` as KnowledgeWord;
const pathKey = (place: KnowledgePlaceId) =>
  `${knowledgePlace(place).labelKey}Path` as KnowledgeWord;

const GROUP_KEY: Record<KnowledgeGroup, KnowledgeWord> = {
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

/** The video's own title: in the interface's language, or in the other one; null when it has none. */
function lessonTitle(lesson: KnowledgeLesson, language: Language): string | null {
  const { titleUk, titleEn } = lesson;
  return (language === 'uk' ? (titleUk ?? titleEn) : (titleEn ?? titleUk)) ?? null;
}

/** `position` is the video's number in the article's list, from 1; the popover has no list. */
function trackStarted(place: KnowledgePlaceId, source: 'popover' | 'atlas', position?: number) {
  markKnowledge(place, 'opened');
  analytics.track('knowledge_video_started', {
    feature_identifier: place,
    source_kind: source,
    ...(position ? { result_position: position } : {})
  });
}

function trackEnded(
  lesson: KnowledgeLesson,
  source: 'popover' | 'atlas',
  watchedMs: number,
  position?: number
) {
  analytics.track('knowledge_video_completed', {
    feature_identifier: lesson.place,
    source_kind: source,
    duration_ms: Math.max(0, Math.round(watchedMs)),
    ...(position ? { result_position: position } : {})
  });
}

/* ---- The popover ----------------------------------------------------------------------- */

export interface KnowledgePopoverProps {
  place: KnowledgePlaceId;
  anchor: RefObject<HTMLElement | null>;
  onClose: () => void;
}

export function KnowledgePopover({ place, anchor, onClose }: KnowledgePopoverProps) {
  const { t, language } = useKnowledgeWords();
  const snapshot = useKnowledgeSnapshot();
  const userId = useOptionalAuth()?.user?.id ?? null;
  const list = useKnowledgeList(userId);
  // The video the popover opened with: watched to the end, it stays, and the next one is the
  // next opening's.
  const [video] = useState(() => snapshot.videos.get(place));
  const title = t(titleKey(place));
  const lesson = video && lessonOf(video);
  const own = lesson && lessonTitle(lesson, language);
  const length = formatVideoLength(video?.durationSeconds ?? null);
  const row = list.lessons.find(known => known.id === lesson?.id) ?? lesson;
  const watching = useWatching(lesson, userId);
  const [short, setShort] = useState(false);

  const hasVideo = !!lesson;
  useEffect(() => {
    if (userId && hasVideo) void loadKnowledgeList(userId);
  }, [userId, hasVideo]);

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
        {row && list.reward && (
          <LessonReward lesson={row} reward={list.reward} short={short} language={language} />
        )}
        <IconButton size="sm" variant="ghost" title="" label={t('teamClose')} onClick={onClose}>
          <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </IconButton>
      </div>
      <p className="kg-popover-summary">{t(summaryKey(place))}</p>
      {lesson && (
        <YouTubePlayer
          youtubeId={lesson.youtubeId}
          title={own ?? title}
          playLabel={t('knowledgePlay', { title: own ?? title })}
          fallbackLabel={t('knowledgeOpenOnYouTube')}
          onStarted={() => {
            trackStarted(place, 'popover');
            watching.start();
          }}
          onProgress={watching.progress}
          onEnded={ms => {
            trackEnded(lesson, 'popover', ms);
            void watching.finish().then(left => setShort(left !== null));
          }}
        />
      )}
      {row && list.reward && <RewardLeft lesson={row} short={short} language={language} />}
      <RewardStage />
      {own && <p className="kg-popover-video">{own}</p>}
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
          {video && video.total > 1
            ? t('knowledgeAllVideos', { count: video.total })
            : t('knowledgeOpenInAtlas')}
        </Button>
      </div>
    </Popover>
  );
}

/* ---- The atlas ------------------------------------------------------------------------- */

function matchesSearch(
  t: Translate,
  place: KnowledgePlaceId,
  needle: string,
  videoTitles: ReadonlyMap<KnowledgePlaceId, string>
): boolean {
  if (!needle) return true;
  const haystack = `${t(titleKey(place))} ${t(pathKey(place))} ${videoTitles.get(place) ?? ''}`;
  return haystack.toLocaleLowerCase().includes(needle);
}

export function KnowledgeAtlas({ request }: { request: AtlasRequest }) {
  const { t, language } = useKnowledgeWords();
  const auth = useOptionalAuth();
  const snapshot = useKnowledgeSnapshot();
  const [search, setSearch] = useState('');
  const article = useRef<HTMLElement>(null);
  const userId = auth?.user?.id ?? null;
  const list = useKnowledgeList(userId);

  // The atlas cannot wait for idle time: it is open, and it draws from the state.
  useEffect(() => {
    if (!userId) return;
    ensureKnowledgeLoaded(userId, { immediate: true });
    void loadKnowledgeList(userId);
  }, [userId]);

  /** What the search reads besides a place's name and path. */
  const videoTitles = useMemo(() => {
    const titles = new Map<KnowledgePlaceId, string>();
    for (const lesson of list.lessons) {
      const own = lessonTitle(lesson, language);
      if (own) titles.set(lesson.place, `${titles.get(lesson.place) ?? ''} ${own}`);
    }
    return titles;
  }, [list.lessons, language]);

  const needle = search.trim().toLocaleLowerCase();
  const fresh = PLACES.filter(
    place => isNewVideo(snapshot, place.id) && matchesSearch(t, place.id, needle, videoTitles)
  );
  const withVideo = PLACES.filter(place => snapshot.videos.has(place.id));
  const watched = withVideo.filter(place => watchedToEnd(snapshot, place.id)).length;
  // An address may name a place this build does not have: it opens the first page instead.
  const asked = PLACES.some(place => place.id === request.place) ? request.place : null;
  const selected: KnowledgePlaceId = asked ?? fresh[0]?.id ?? PLACES[0].id;

  const groups = useMemo(
    () =>
      KNOWLEDGE_GROUPS.map(group => ({
        group,
        places: PLACES.filter(
          place => place.group === group && matchesSearch(t, place.id, needle, videoTitles)
        )
      })).filter(entry => entry.places.length > 0),
    [needle, t, videoTitles]
  );

  // One column on a narrow screen: the article stands under the whole contents, so the place
  // asked for is brought to the eye. Side by side both are at their top already.
  useEffect(() => {
    if (asked) article.current?.scrollIntoView?.({ block: 'start' });
  }, [asked]);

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
          onClick={() => showAtlasPlace(place)}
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
          key={selected}
          place={selected}
          userId={userId}
          spaceId={request.spaceId}
          articleRef={article}
          onShow={showAtlasPlace}
        />
      </div>
      <RewardStage />
    </Modal>
  );
}

/** How many places «Поруч» offers: the article's neighbours in its section of the contents. */
const NEARBY = 4;

function AtlasArticle({
  place,
  userId,
  spaceId,
  articleRef,
  onShow
}: {
  place: KnowledgePlaceId;
  userId: string | null;
  spaceId: string | null;
  articleRef: RefObject<HTMLElement | null>;
  onShow: (place: KnowledgePlaceId) => void;
}) {
  const { t } = useKnowledgeWords();
  const title = t(titleKey(place));
  const route = placeRoute(place, spaceId);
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
      <ArticleVideos place={place} userId={userId} />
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

/** The video the person chose: `run` counts the presses, so the same row can play again. */
type Choice = { id: number | null; run: number; play: boolean };

/**
 * The player and, for more than one video, their list: a press on a row plays it in the player
 * above. It starts on the first video not watched yet; one watched to the end gets its tick and
 * hands the player to the next, which waits on its poster. One that ended with parts jumped over
 * keeps the player while there are чарунки to earn, and says how much is left.
 */
function ArticleVideos({ place, userId }: { place: KnowledgePlaceId; userId: string | null }) {
  const { t, language } = useKnowledgeWords();
  const snapshot = useKnowledgeSnapshot();
  const list = useKnowledgeList(userId);
  const [choice, setChoice] = useState<Choice | null>(null);
  const [started, setStarted] = useState(false);
  const [short, setShort] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const refocus = useRef(false);

  const offered = snapshot.videos.get(place);
  const listed = list.status === 'ready';
  const lessons = listed
    ? list.lessons.filter(lesson => lesson.place === place)
    : offered
      ? [lessonOf(offered)]
      : [];
  const current =
    lessons.find(lesson => choice && lesson.id === choice.id) ??
    lessons.find(lesson => !lesson.watched) ??
    lessons[0];
  const watching = useWatching(current, userId);
  const replayed = useRef(false);
  const playing = useRef('');
  playing.current = `${current?.id}:${choice?.run ?? 0}`;
  // A video that ended took its player, and the focus in it, away: the next one's poster has it.
  useEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    box.current?.querySelector<HTMLElement>('.ui-youtube-poster')?.focus();
  }, [current?.id]);
  if (!current) return null;

  const placeTitle = t(titleKey(place));
  const own = lessonTitle(current, language);
  const title = own ?? placeTitle;
  // The list is on its way: its rows stand in, and nothing is said that they will take back.
  const coming = list.status === 'loading' && offered && offered.total > 1 ? offered.total : 0;
  const length = formatVideoLength(current.durationSeconds);
  const index = lessons.indexOf(current);
  const position = listed ? index + 1 : undefined;
  const chosen = choice && choice.id === current.id ? choice : null;
  const run = chosen?.run ?? 0;

  const play = (lesson: KnowledgeLesson) => {
    if (started && lesson.id === current.id) return;
    setStarted(false);
    setChoice({ id: lesson.id, run: (choice?.run ?? 0) + 1, play: true });
  };
  const { reward } = list;
  const ended = async (ms: number) => {
    trackEnded(current, 'atlas', ms, position);
    setStarted(false);
    const mine = playing.current;
    const left = await watching.finish();
    if (left !== null && reward && current.id !== null && !reward.paid.has(current.id)) {
      setShort(current.id);
      return;
    }
    // Another one was chosen, or this one started over, while the database answered.
    if (playing.current !== mine || replayed.current) return;
    const next = lessons[index + 1];
    refocus.current =
      !!next && !!box.current?.querySelector('.ui-youtube')?.contains(document.activeElement);
    setChoice(next ? { id: next.id, run: 0, play: false } : { id: current.id, run, play: false });
  };

  return (
    <div ref={box} className="kg-atlas-video">
      <YouTubePlayer
        key={`${current.id}:${run}`}
        youtubeId={current.youtubeId}
        title={title}
        playLabel={t('knowledgePlay', { title })}
        fallbackLabel={t('knowledgeOpenOnYouTube')}
        startNow={chosen?.play}
        onStarted={() => {
          trackStarted(place, 'atlas', position);
          watching.start();
          setStarted(true);
          // A fresh list that says «watched» must not take the player from what is playing.
          setChoice(kept => kept ?? { id: current.id, run: 0, play: false });
        }}
        onProgress={sample => {
          replayed.current = sample.state === 1;
          watching.progress(sample);
        }}
        onEnded={ms => void ended(ms)}
      />
      {(reward ?? (coming > 0 && paidAccessState().paid)) && (lessons.length > 1 || coming > 0) && (
        // One video of the state is not the list yet: nothing is counted from it.
        <RewardMore lessons={lessons} reward={listed ? reward : null} language={language} />
      )}
      {lessons.length > 1 && (
        <ol className="kg-lessons" aria-label={t('knowledgeLessons')}>
          {lessons.map((lesson, at) => {
            const isCurrent = lesson === current;
            const time = formatVideoLength(lesson.durationSeconds);
            return (
              <li key={lesson.id}>
                <Button
                  variant="ghost"
                  color="neutral"
                  size="sm"
                  block
                  className="kg-lesson"
                  aria-current={isCurrent ? 'true' : undefined}
                  onClick={() => play(lesson)}
                >
                  <span
                    className={['kg-lesson-mark', lesson.watched && !isCurrent && 'is-watched']
                      .filter(Boolean)
                      .join(' ')}
                    aria-hidden="true"
                  >
                    {isCurrent ? (
                      <Play size={ICON_SIZE} strokeWidth={ICON_STROKE} />
                    ) : lesson.watched ? (
                      <Check size={ICON_SIZE} strokeWidth={ICON_STROKE} />
                    ) : (
                      at + 1
                    )}
                  </span>
                  <span className="kg-lesson-title">
                    {lessonTitle(lesson, language) ?? placeTitle}
                  </span>
                  {lesson.watched && (
                    <span className="visually-hidden">{t('knowledgeWatched')}</span>
                  )}
                  {reward && (
                    <LessonReward
                      lesson={lesson}
                      reward={reward}
                      short={short === lesson.id}
                      language={language}
                    />
                  )}
                  {time && <span className="kg-atlas-length">{time}</span>}
                </Button>
              </li>
            );
          })}
        </ol>
      )}
      {coming > 0 && (
        <LoadingState className="kg-lessons-coming" count={coming} label={t('knowledgeLessons')} />
      )}
      {list.status === 'error' && offered && offered.total > 1 && userId && (
        <div className="kg-lessons-failed" role="status">
          <span>{t('knowledgeListFailed')}</span>
          <Button size="sm" variant="outline" onClick={() => void loadKnowledgeList(userId)}>
            {t('tryAgain')}
          </Button>
        </div>
      )}
      <div className="kg-atlas-video-foot">
        {lessons.length === 1 && !coming && length && (
          <span className="kg-atlas-only">
            <span className="kg-atlas-length">
              {own ? `${own} · ${length}` : t('knowledgeVideoMeta', { length })}
            </span>
            {reward && (
              <LessonReward
                lesson={current}
                reward={reward}
                short={short === current.id}
                language={language}
              />
            )}
          </span>
        )}
        {reward && <RewardLeft lesson={current} short={short === current.id} language={language} />}
        {/* The way back after «Більше не показувати»: untick, and the pin returns. */}
        <Checkbox
          size="sm"
          label={t('knowledgeDontShow')}
          checked={isDismissed(snapshot, place)}
          onChange={checked => markKnowledge(place, checked ? 'dismissed' : 'restored')}
        />
      </div>
    </div>
  );
}
