import { useCallback, useEffect, useId, useState, type KeyboardEvent } from 'react';
import { KNOWLEDGE_PLACES, parseYouTubeId, type KnowledgePlaceId } from '@video-compressor/shared';
import type { AdminKnowledgeVideo } from '../../api/knowledge';
import { knowledgeWrites } from '../../api/knowledge-writes';
import {
  Alert,
  Button,
  Card,
  Input,
  Table,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow
} from '../../components/ui/index';
import { formatDate } from '../../format';
import { useI18n, type TranslationKey } from '../../i18n';

/**
 * 094 — the owner's table of video hints: one row per place, the YouTube link in whatever form
 * it was copied, the length, and who changed it when. Saving a new link raises the version,
 * so every pin of that place turns «new» again; clearing it leaves the place without a pin.
 * No code and no release: a person sees the change on their next session.
 */

type Draft = { link: string; duration: string };

const MAX_SECONDS = 900;

function parseSeconds(text: string): number | null | 'invalid' {
  const value = text.trim();
  if (!value) return null;
  if (!/^[0-9]{1,3}$/u.test(value)) return 'invalid';
  const seconds = Number(value);
  return seconds >= 1 && seconds <= MAX_SECONDS ? seconds : 'invalid';
}

const poster = (id: string) => `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;

export function KnowledgeVideosPanel() {
  const { t, language } = useI18n();
  const headingId = useId();
  const [rows, setRows] = useState<Map<string, AdminKnowledgeVideo> | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<'load' | 'save' | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const locale = language === 'uk' ? 'uk' : 'en';

  const load = useCallback(async () => {
    try {
      const list = await knowledgeWrites.adminList();
      setRows(new Map(list.map(row => [row.place, row])));
      setProblem(null);
    } catch {
      setProblem('load');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const draftOf = (place: KnowledgePlaceId): Draft => {
    const row = rows?.get(place);
    return (
      drafts[place] ?? {
        link: row?.youtubeId ?? '',
        duration: row?.durationSeconds ? String(row.durationSeconds) : ''
      }
    );
  };

  const write = async (
    place: KnowledgePlaceId,
    youtubeId: string | null,
    seconds: number | null
  ) => {
    setBusy(place);
    setProblem(null);
    setSaved(null);
    try {
      await knowledgeWrites.adminSet(place, youtubeId, seconds);
      setDrafts(current => {
        const next = { ...current };
        delete next[place];
        return next;
      });
      setSaved(place);
      await load();
    } catch {
      setProblem('save');
    } finally {
      setBusy(null);
    }
  };

  const save = (place: KnowledgePlaceId) => {
    const draft = draftOf(place);
    const id = draft.link.trim() ? parseYouTubeId(draft.link) : null;
    const seconds = parseSeconds(draft.duration);
    if ((draft.link.trim() && !id) || seconds === 'invalid') return;
    void write(place, id, id ? seconds : null);
  };

  const keys = (place: KnowledgePlaceId) => (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    save(place);
  };

  return (
    <Card className="admin-card knowledge-videos-card" aria-labelledby={headingId}>
      <div className="admin-card-heading">
        <div>
          <h3 id={headingId}>{t('adminKnowledgeTitle')}</h3>
        </div>
        <Button size="sm" color="neutral" variant="outline" onClick={() => void load()}>
          {t('adminKnowledgeRefresh')}
        </Button>
      </div>
      {problem && (
        <Alert color="error" live="alert">
          {problem === 'load' ? t('adminKnowledgeLoadFailed') : t('adminKnowledgeSaveFailed')}
        </Alert>
      )}
      <Table
        size="sm"
        className="admin-table knowledge-videos-table"
        columns="minmax(max-content, 1.2fr) minmax(0, 2fr) minmax(0, 0.7fr) auto minmax(0, 1.2fr) auto auto"
        aria-labelledby={headingId}
      >
        <TableHeader>
          <TableHeaderCell>{t('adminKnowledgePlace')}</TableHeaderCell>
          <TableHeaderCell>{t('adminKnowledgeLink')}</TableHeaderCell>
          <TableHeaderCell>{t('adminKnowledgeDuration')}</TableHeaderCell>
          <TableHeaderCell>{t('adminKnowledgeVersion')}</TableHeaderCell>
          <TableHeaderCell>{t('adminKnowledgeChanged')}</TableHeaderCell>
          <TableHeaderCell>{t('adminKnowledgePreview')}</TableHeaderCell>
          <TableHeaderCell>
            <span className="sr-only">{t('adminKnowledgeSave')}</span>
          </TableHeaderCell>
        </TableHeader>
        {KNOWLEDGE_PLACES.map(place => {
          const row = rows?.get(place.id);
          const draft = draftOf(place.id);
          const title = t(place.labelKey as TranslationKey);
          const parsed = draft.link.trim() ? parseYouTubeId(draft.link) : null;
          const badLink = draft.link.trim().length > 0 && parsed === null;
          const seconds = parseSeconds(draft.duration);
          const badDuration = seconds === 'invalid';
          const changed =
            (parsed ?? null) !== (row?.youtubeId ?? null) ||
            (seconds === 'invalid' ? true : seconds) !== (row?.durationSeconds ?? null);
          const linkErrorId = `${headingId}-${place.id}-link`;
          const durationErrorId = `${headingId}-${place.id}-duration`;
          const setDraft = (patch: Partial<Draft>) =>
            setDrafts(current => ({ ...current, [place.id]: { ...draft, ...patch } }));
          return (
            <TableRow key={place.id} busy={busy === place.id}>
              <TableCell>
                <span className="knowledge-videos-place">
                  <span>{title}</span>
                  <small>{place.id}</small>
                </span>
              </TableCell>
              <TableCell>
                <Input
                  size="sm"
                  autoComplete="off"
                  spellCheck={false}
                  aria-label={`${t('adminKnowledgeLink')}: ${title}`}
                  aria-describedby={badLink ? linkErrorId : undefined}
                  invalid={badLink}
                  value={draft.link}
                  onChange={event => setDraft({ link: event.target.value })}
                  onKeyDown={keys(place.id)}
                />
                {badLink && (
                  <small id={linkErrorId} className="knowledge-videos-error">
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
                  aria-label={`${t('adminKnowledgeDuration')}: ${title}`}
                  aria-describedby={badDuration ? durationErrorId : undefined}
                  invalid={badDuration}
                  value={draft.duration}
                  onChange={event => setDraft({ duration: event.target.value })}
                  onKeyDown={keys(place.id)}
                />
                {badDuration && (
                  <small id={durationErrorId} className="knowledge-videos-error">
                    {t('adminKnowledgeBadDuration')}
                  </small>
                )}
              </TableCell>
              <TableCell>{row?.youtubeId ? row.version : '—'}</TableCell>
              <TableCell>
                {row?.updatedAt ? (
                  <span className="knowledge-videos-place">
                    <span>{formatDate(row.updatedAt, locale)}</span>
                    {row.updatedByEmail && <small>{row.updatedByEmail}</small>}
                  </span>
                ) : (
                  '—'
                )}
              </TableCell>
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
              <TableCell>
                <span className="knowledge-videos-actions">
                  <Button
                    size="sm"
                    color="primary"
                    loading={busy === place.id}
                    disabled={!changed || badLink || badDuration || busy !== null}
                    onClick={() => save(place.id)}
                  >
                    {saved === place.id && !changed
                      ? t('adminKnowledgeSaved')
                      : t('adminKnowledgeSave')}
                  </Button>
                  <Button
                    size="sm"
                    color="neutral"
                    variant="ghost"
                    disabled={!row?.youtubeId || busy !== null}
                    onClick={() => void write(place.id, null, null)}
                  >
                    {t('adminKnowledgeClear')}
                  </Button>
                </span>
              </TableCell>
            </TableRow>
          );
        })}
      </Table>
    </Card>
  );
}
