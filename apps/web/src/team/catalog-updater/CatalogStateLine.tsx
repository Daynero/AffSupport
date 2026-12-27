import type { CatalogRegistryRow } from '../../api/team';
import { Link } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { CatalogFixButton, catalogFixActionFor } from '../catalogFixActions';
import { CatalogRowWordCell, catalogWordTitle } from './CatalogRowWordCell';
import type { CatalogRowWord } from './catalogRowWord';

/**
 * What a catalog's state needs from a person, one way on (091): the state word, the one sentence
 * behind it and — when there is something to repair — the one button that repairs it. The history
 * and the card draw this same piece, so a catalog says the same thing in both.
 *
 * `catalogStandingFix` is the rule of «there is something to repair»: such a cause is not cured by
 * trying again, so the history leaves «Try again» out where it is.
 */
export type CatalogStandingFix =
  | { kind: 'other_folder' }
  | { kind: 'reconnect'; code: 'NEEDS_REAUTH' | 'ROOT_MISSING' }
  | { kind: 'fix'; code: string };

const DRIVE_CODES = new Set([
  'NEEDS_REAUTH',
  'ROOT_MISSING',
  'DRIVE_UNAVAILABLE',
  'CONNECTION_DETACHED'
]);

export function catalogStandingFix(
  row: Pick<CatalogRegistryRow, 'driveConnection' | 'lastUpdateError'>
): CatalogStandingFix | null {
  const state = row.driveConnection?.state;
  if (state === 'detached') return { kind: 'other_folder' };
  if (state === 'needs_reauth' || state === 'root_missing')
    return { kind: 'reconnect', code: state === 'root_missing' ? 'ROOT_MISSING' : 'NEEDS_REAUTH' };
  // Drive works again: the failure was passing, trying again is the way on.
  if (state === 'connected' && row.lastUpdateError && DRIVE_CODES.has(row.lastUpdateError))
    return null;
  const action = catalogFixActionFor(row.lastUpdateError);
  return row.lastUpdateError && action && action !== 'retry'
    ? { kind: 'fix', code: row.lastUpdateError }
    : null;
}

export function CatalogStateLine({
  row,
  teamId,
  word,
  when,
  shortWhen,
  hideCalm = false,
  live = false,
  after,
  children
}: {
  row: CatalogRegistryRow;
  teamId: string;
  word: CatalogRowWord;
  when: (iso: string) => string;
  shortWhen: (iso: string) => string;
  /** Leave the sentence out for the calm words (updated, new). */
  hideCalm?: boolean;
  /** The history announces its state to a reader when it opens or changes. */
  live?: boolean;
  /** More beside the word, on its line. */
  children?: React.ReactNode;
  /** Quiet actions that stand in one row after the repair (or alone when there is none). */
  after?: React.ReactNode;
}) {
  const { t } = useI18n();
  const calm = word.word === 'updated' || word.word === 'new';
  const reason = calm && hideCalm ? undefined : catalogWordTitle(row, word, t, when, shortWhen);
  const fix = calm ? null : catalogStandingFix(row);
  return (
    <div className="catalog-state-line" aria-live={live ? 'polite' : undefined}>
      <div className="catalog-card-line">
        <CatalogRowWordCell row={row} word={word} when={when} shortWhen={shortWhen} />
        {reason && !calm && <span className="text-ink-muted">{reason}</span>}
        {children}
      </div>
      {(fix || after) && (
        <div className="catalog-card-line">
          {!fix ? null : fix.kind === 'other_folder' ? (
            row.sheetUrl ? (
              <Link href={row.sheetUrl} target="_blank" rel="noopener noreferrer">
                {t('catalogIconsOpenSheet')}
              </Link>
            ) : null
          ) : (
            <CatalogFixButton teamId={teamId} code={fix.code} />
          )}
          {after}
        </div>
      )}
    </div>
  );
}
