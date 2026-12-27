import { useCallback, useEffect, useId, useState, type KeyboardEvent } from 'react';
import { ChevronDown, ChevronUp, Trash2 } from 'lucide-react';
import { KNOWLEDGE_PLACES, parseYouTubeId, type KnowledgePlaceId } from '@video-compressor/shared';
import { knowledgeAdmin, type AdminKnowledgeVideo } from '../../api/knowledge-admin';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import {
  Alert,
  Button,
  Card,
  ConfirmDialog,
  IconButton,
  Input,
  LoadingState,
  Table,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow
} from '../../components/ui/index';
import { knowledgeNames, placeNameKey, useWords } from '../../knowledge/knowledge-names';
import { knowledgeVideosWords } from './knowledge-videos-words';

/**
 * 094 — the owner's lists of videos: each place of the atlas with its videos in the order people
 * see them. A video has a title in two languages (empty: people see the place's name), the
 * YouTube link in whatever form it was copied, and its length. A new link turns the place's pin
 * «new» again; the order, a title or a removal does not. No code and no release: a person sees
 * the change on their next session.
 */

type Draft = { link: string; duration: string; titleUk: string; titleEn: string };
type Problem = 'load' | 'save' | 'repeated';

const EMPTY_DRAFT: Draft = { link: '', duration: '', titleUk: '', titleEn: '' };
const MAX_SECONDS = 900;
const MAX_TITLE = 120;

function parseSeconds(text: string): number | null {
  const value = text.trim();
  if (!/^[0-9]{1,3}$/u.test(value)) return null;
  const seconds = Number(value);
  return seconds >= 1 && seconds <= MAX_SECONDS ? seconds : null;
}

const poster = (id: string) => `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;

const savedDraft = (video: AdminKnowledgeVideo): Draft => ({
  link: video.youtubeId ?? '',
  duration: video.durationSeconds ? String(video.durationSeconds) : '',
  titleUk: video.titleUk,
  titleEn: video.titleEn
});

const newKey = (place: KnowledgePlaceId) => `new:${place}`;

export function KnowledgeVideosPanel() {
  const { t, language } = useWords(knowledgeVideosWords);
  const { t: placeName } = useWords(knowledgeNames);
  const headingId = useId();
  const [videos, setVideos] = useState<AdminKnowledgeVideo[] | null>(null);
  /** What was typed and not saved, by the video's id, or by `new:<place>` for one being added. */
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [removing, setRemoving] = useState<{ id: number; title: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setVideos(await knowledgeAdmin.list());
      return true;
    } catch {
      return false;
    }
  }, []);

  const refresh = useCallback(async () => {
    setProblem((await load()) ? null : 'load');
  }, [load]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const dropDraft = (key: string) =>
    setDrafts(current => {
      const next = { ...current };
      delete next[key];
      return next;
    });

  /** One write at a time; whatever came of it, the lists are read again. */
  const write = async (key: string, run: () => Promise<void>): Promise<boolean> => {
    setBusy(key);
    setProblem(null);
    setSaved(null);
    let failed: Problem | null = null;
    try {
      await run();
    } catch (error) {
      failed =
        error instanceof Error && error.message.includes('KNOWLEDGE_VIDEO_REPEATED')
          ? 'repeated'
          : 'save';
    }
    const read = await load();
    setProblem(failed ?? (read ? null : 'load'));
    setBusy(null);
    return failed === null;
  };

  const save = async (place: KnowledgePlaceId, id: number | null, draft: Draft) => {
    const key = id === null ? newKey(place) : String(id);
    const youtubeId = parseYouTubeId(draft.link);
    const durationSeconds = parseSeconds(draft.duration);
    if (!youtubeId || durationSeconds === null) return;
    const done = await write(key, () =>
      knowledgeAdmin.save({
        id,
        place,
        youtubeId,
        durationSeconds,
        titleUk: draft.titleUk.trim(),
        titleEn: draft.titleEn.trim()
      })
    );
    if (!done) return;
    dropDraft(key);
    setSaved(key);
  };

  const move = (place: KnowledgePlaceId, list: AdminKnowledgeVideo[], from: number, to: number) => {
    const ids = list.map(video => video.id);
    const [id] = ids.splice(from, 1);
    ids.splice(to, 0, id!);
    void write(String(id), () => knowledgeAdmin.order(place, ids));
  };

  const row = (
    place: KnowledgePlaceId,
    placeTitle: string,
    list: AdminKnowledgeVideo[],
    video: AdminKnowledgeVideo | null
  ) => {
    const key = video ? String(video.id) : newKey(place);
    const index = video ? list.indexOf(video) : list.length;
    const base = video ? savedDraft(video) : EMPTY_DRAFT;
    const draft = drafts[key] ?? base;
    const parsed = parseYouTubeId(draft.link);
    const seconds = parseSeconds(draft.duration);
    const badLink = draft.link.trim().length > 0 && parsed === null;
    const badDuration = draft.duration.trim().length > 0 && seconds === null;
    const changed =
      parsed !== (video?.youtubeId ?? null) ||
      seconds !== (video?.durationSeconds ?? null) ||
      draft.titleUk.trim() !== base.titleUk ||
      draft.titleEn.trim() !== base.titleEn;
    const ready = parsed !== null && seconds !== null;
    const own = language === 'uk' ? base.titleUk || base.titleEn : base.titleEn || base.titleUk;
    const name = `${own || placeTitle}, ${index + 1}`;
    const errorId = `${headingId}-${key}`;
    const setDraft = (patch: Partial<Draft>) =>
      setDrafts(current => ({ ...current, [key]: { ...(current[key] ?? base), ...patch } }));
    const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      if (changed && ready && busy === null) void save(place, video?.id ?? null, draft);
    };
    const title = (field: 'titleUk' | 'titleEn', label: string) => (
      <TableCell>
        <Input
          size="sm"
          autoComplete="off"
          maxLength={MAX_TITLE}
          aria-label={`${label}: ${name}`}
          value={draft[field]}
          onChange={event => setDraft({ [field]: event.target.value })}
          onKeyDown={onKeyDown}
        />
      </TableCell>
    );
    return (
      <TableRow key={key} busy={busy === key}>
        <TableCell>{index + 1}</TableCell>
        <TableCell>
          {parsed ? (
            <img
              className="knowledge-videos-poster"
              src={poster(parsed)}
              alt=""
              loading="lazy"
              decoding="async"
            />
          ) : (
            '—'
          )}
        </TableCell>
        {title('titleUk', t('adminKnowledgeTitleUk'))}
        {title('titleEn', t('adminKnowledgeTitleEn'))}
        <TableCell>
          <Input
            size="sm"
            autoComplete="off"
            spellCheck={false}
            aria-label={`${t('adminKnowledgeLink')}: ${name}`}
            aria-describedby={badLink ? `${errorId}-link` : undefined}
            invalid={badLink}
            value={draft.link}
            onChange={event => setDraft({ link: event.target.value })}
            onKeyDown={onKeyDown}
          />
          {badLink && (
            <small id={`${errorId}-link`} className="knowledge-videos-error">
              {t('adminKnowledgeBadLink')}
            </small>
          )}
        </TableCell>
        <TableCell>
          <Input
            size="sm"
            width="narrow"
            inputMode="numeric"
            autoComplete="off"
            aria-label={`${t('adminKnowledgeDuration')}: ${name}`}
            aria-describedby={badDuration ? `${errorId}-duration` : undefined}
            invalid={badDuration}
            value={draft.duration}
            onChange={event => setDraft({ duration: event.target.value })}
            onKeyDown={onKeyDown}
          />
          {badDuration && (
            <small id={`${errorId}-duration`} className="knowledge-videos-error">
              {t('adminKnowledgeBadDuration')}
            </small>
          )}
        </TableCell>
        <TableCell>
          <span className="knowledge-videos-actions">
            {video && (
              <>
                <IconButton
                  size="sm"
                  variant="ghost"
                  label={`${t('adminKnowledgeUp')}: ${name}`}
                  title={t('adminKnowledgeUp')}
                  disabled={index === 0 || busy !== null}
                  onClick={() => move(place, list, index, index - 1)}
                >
                  <ChevronUp size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                </IconButton>
                <IconButton
                  size="sm"
                  variant="ghost"
                  label={`${t('adminKnowledgeDown')}: ${name}`}
                  title={t('adminKnowledgeDown')}
                  disabled={index === list.length - 1 || busy !== null}
                  onClick={() => move(place, list, index, index + 1)}
                >
                  <ChevronDown size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                </IconButton>
              </>
            )}
            <Button
              size="sm"
              color="primary"
              loading={busy === key}
              disabled={!changed || !ready || busy !== null}
              onClick={() => void save(place, video?.id ?? null, draft)}
            >
              {saved === key && !changed ? t('adminKnowledgeSaved') : t('adminKnowledgeSave')}
            </Button>
            <IconButton
              size="sm"
              variant="ghost"
              label={`${t('adminKnowledgeRemove')}: ${name}`}
              title={t('adminKnowledgeRemove')}
              disabled={busy !== null}
              onClick={() =>
                video ? setRemoving({ id: video.id, title: own || placeTitle }) : dropDraft(key)
              }
            >
              <Trash2 size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            </IconButton>
          </span>
        </TableCell>
      </TableRow>
    );
  };

  return (
    <Card className="admin-card knowledge-videos-card" aria-labelledby={headingId}>
      <div className="admin-card-heading">
        <div>
          <h3 id={headingId}>{t('adminKnowledgeTitle')}</h3>
        </div>
        <Button size="sm" color="neutral" variant="outline" onClick={() => void refresh()}>
          {t('adminKnowledgeRefresh')}
        </Button>
      </div>
      {problem && (
        <Alert color="error" live="alert">
          {problem === 'load'
            ? t('adminKnowledgeLoadFailed')
            : problem === 'repeated'
              ? t('adminKnowledgeRepeated')
              : t('adminKnowledgeSaveFailed')}
        </Alert>
      )}
      {!videos && !problem && <LoadingState count={6} label={t('loading')} />}
      {videos &&
        KNOWLEDGE_PLACES.map(({ id: place, labelKey }) => {
          const placeTitle = placeName(placeNameKey(labelKey));
          const placeId = `${headingId}-${place}`;
          const list = videos.filter(video => video.place === place);
          const adding = newKey(place) in drafts;
          return (
            <section key={place} className="knowledge-videos-section" aria-labelledby={placeId}>
              <div className="knowledge-videos-head">
                <h4 id={placeId} className="knowledge-videos-place">
                  <span>{placeTitle}</span>
                  <small>{place}</small>
                </h4>
                <Button
                  size="sm"
                  color="neutral"
                  variant="outline"
                  aria-label={`${t('adminKnowledgeAdd')}: ${placeTitle}`}
                  disabled={adding}
                  onClick={() =>
                    setDrafts(current => ({ ...current, [newKey(place)]: EMPTY_DRAFT }))
                  }
                >
                  {t('adminKnowledgeAdd')}
                </Button>
              </div>
              {(list.length > 0 || adding) && (
                <Table
                  size="sm"
                  className="admin-table knowledge-videos-table"
                  columns="2ch minmax(0, 0.6fr) minmax(0, 1.4fr) minmax(0, 1.4fr) minmax(0, 1.2fr) minmax(0, 0.6fr) minmax(0, 1.6fr)"
                  aria-labelledby={placeId}
                >
                  <TableHeader>
                    <TableHeaderCell>{t('adminKnowledgeOrder')}</TableHeaderCell>
                    <TableHeaderCell>{t('adminKnowledgePreview')}</TableHeaderCell>
                    <TableHeaderCell>{t('adminKnowledgeTitleUk')}</TableHeaderCell>
                    <TableHeaderCell>{t('adminKnowledgeTitleEn')}</TableHeaderCell>
                    <TableHeaderCell>{t('adminKnowledgeLink')}</TableHeaderCell>
                    <TableHeaderCell>{t('adminKnowledgeDuration')}</TableHeaderCell>
                    <TableHeaderCell>
                      <span className="sr-only">{t('adminKnowledgeSave')}</span>
                    </TableHeaderCell>
                  </TableHeader>
                  {list.map(video => row(place, placeTitle, list, video))}
                  {adding && row(place, placeTitle, list, null)}
                </Table>
              )}
            </section>
          );
        })}
      {removing && (
        <ConfirmDialog
          title={t('adminKnowledgeRemoveTitle')}
          body={t('adminKnowledgeRemoveBody', { title: removing.title })}
          confirmLabel={t('adminKnowledgeRemove')}
          cancelLabel={t('cancel')}
          busy={busy !== null}
          onCancel={() => setRemoving(null)}
          onConfirm={() => {
            const { id } = removing;
            void write(String(id), () => knowledgeAdmin.remove(id)).then(done => {
              if (done) dropDraft(String(id));
              setRemoving(null);
            });
          }}
        />
      )}
    </Card>
  );
}
