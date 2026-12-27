import { useMemo, useState } from 'react';
import type { LandingPage } from '@video-compressor/shared';
import { Button, Checkbox, Modal } from '../components/ui/index';
import { useI18n } from '../i18n';
import { useWords } from './language';
import { excerpt, type Review, type ReviewRow } from './matches';

/** So many are drawn at first; the rest, ticked too, at a press. */
const FIRST = 100;

/** Every place a change goes to, page by page, before it is made (097). */
export function ReviewDialog({
  review,
  pages,
  onClose
}: {
  review: Review;
  pages: readonly LandingPage[];
  onClose: () => void;
}) {
  const { t, languageName, replacePlaces } = useWords();
  const { rows } = review;
  const [without, setWithout] = useState<ReadonlySet<string>>(
    () => new Set(rows.filter(row => row.replaced).map(row => row.id))
  );
  const [most, setMost] = useState(FIRST);
  const groups = useMemo(() => {
    const titles = new Map(pages.map(({ path, title }) => [path, title]));
    const byPage = new Map<string, ReviewRow[]>();
    for (const row of rows) {
      const group = byPage.get(row.page);
      if (group) group.push(row);
      else byPage.set(row.page, [row]);
    }
    return [...byPage].map(([page, own]) => ({ page, title: titles.get(page) ?? page, rows: own }));
  }, [rows, pages]);
  const drawn = useMemo(() => new Set(rows.slice(0, most).map(row => row.id)), [rows, most]);
  const count = (some: readonly ReviewRow[]) => some.filter(row => !without.has(row.id)).length;
  const chosen = count(rows);
  const several = new Set(rows.map(row => row.language)).size > 1;
  const tick = (some: readonly ReviewRow[], checked: boolean) =>
    setWithout(before => {
      const next = new Set(before);
      for (const { id } of some)
        if (checked) next.delete(id);
        else next.add(id);
      return next;
    });

  return (
    <Modal
      open
      onClose={onClose}
      title={review.title}
      size="lg"
      footer={
        <>
          {review.cost && (
            <small className="landing-editor-whole">
              {t('landingEditorWholePrice', { price: review.cost })}
            </small>
          )}
          <Button variant="outline" color="neutral" onClick={onClose}>
            {t('cancel')}
          </Button>
          {review.only && (
            <Button
              variant="outline"
              color="neutral"
              onClick={() => {
                onClose();
                review.only?.();
              }}
            >
              {t('landingEditorOnlyHere')}
            </Button>
          )}
          <Button
            disabled={!chosen}
            onClick={() => {
              onClose();
              review.apply(without);
            }}
          >
            {replacePlaces(chosen)}
          </Button>
        </>
      }
    >
      <div className="landing-editor-matches">
        {groups.map(group => {
          const seen = group.rows.filter(row => drawn.has(row.id));
          if (!seen.length) return null;
          const off = group.rows.filter(row => without.has(row.id)).length;
          return (
            <section key={group.page} aria-label={group.title}>
              <Checkbox
                checked={off === 0}
                indeterminate={off > 0 && off < group.rows.length}
                onChange={checked => tick(group.rows, checked)}
                label={
                  <strong>
                    {group.title} · {count(group.rows)}
                  </strong>
                }
              />
              <ul>
                {seen.map(row => (
                  <li key={row.id}>
                    <Checkbox
                      size="sm"
                      checked={!without.has(row.id)}
                      onChange={checked => tick([row], checked)}
                      label={
                        <>
                          <Match row={row} />
                          {several && row.language && (
                            <small className="landing-editor-note">
                              {' '}
                              {languageName(row.language)}
                            </small>
                          )}
                        </>
                      }
                    />
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
        {rows.length > most && (
          <Button variant="ghost" color="neutral" onClick={() => setMost(rows.length)}>
            {t('landingEditorMoreMatches', { count: rows.length - most })}
          </Button>
        )}
      </div>
    </Modal>
  );
}

function Match({ row }: { row: ReviewRow }) {
  const { t } = useI18n();
  if (row.before === undefined || row.after === undefined)
    return t(row.replaced ? 'landingEditorAnotherFile' : 'landingEditorSameFile');
  const { lead, was, now, tail } = excerpt(row.before, row.after);
  return (
    <span className="landing-editor-match">
      {lead}
      <del>{was}</del> <ins>{now}</ins>
      {tail}
    </span>
  );
}
