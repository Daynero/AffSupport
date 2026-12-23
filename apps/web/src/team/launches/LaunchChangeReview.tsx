import { useId, useState } from 'react';
import {
  launchCarriedOverrides,
  type LaunchCarriedOverrides,
  type LaunchManualEdits
} from '@video-compressor/shared';
import { FileSpreadsheet, Film, Link, Megaphone, Settings2, TriangleAlert } from 'lucide-react';
import { Alert, Button, Card, Checkbox } from '../../components/ui/index';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { useI18n } from '../../i18n';
export function LaunchChangeReview({
  impact,
  restitch,
  edits,
  disabled,
  onConfirm,
  onCancel
}: {
  impact: {
    namesChanged: boolean;
    urlChanged: boolean;
    catalogChanged: boolean;
    mediaChanged: boolean;
  };
  restitch: boolean;
  /** Result edits made by hand, listed so that none leaves without a word. */
  edits: LaunchManualEdits | null;
  disabled: boolean;
  onConfirm: (carry: LaunchCarriedOverrides | undefined) => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const titleId = useId();
  const editsId = useId();
  // A link the settings now make differently is newer than the edit: keeping the old one is asked.
  const [keep, setKeep] = useState({ link: edits?.link?.moved === false, names: true });
  const videoChanged = restitch && impact.mediaChanged;
  const changes = [
    ...(impact.namesChanged ? [{ Icon: Megaphone, label: t('launchesReviewCampaigns') }] : []),
    ...(impact.urlChanged ? [{ Icon: Link, label: t('launchesReviewUrl') }] : []),
    ...(impact.catalogChanged
      ? [{ Icon: FileSpreadsheet, label: t('launchesReviewCatalog') }]
      : []),
    ...(videoChanged ? [{ Icon: Film, label: t('launchesReviewVideo') }] : [])
  ];
  if (changes.length === 0) {
    changes.push({ Icon: Settings2, label: t('launchesReviewConfigOnly') });
  }
  return (
    <Card
      as="section"
      className="launch-change-review"
      title={t('launchesReviewTitle')}
      titleId={titleId}
    >
      <ul className="launch-change-review-items">
        {changes.map(({ Icon, label }) => (
          <li key={label}>
            <Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            <span>{label}</span>
          </li>
        ))}
      </ul>
      {edits && (
        <section className="launch-change-review-edits" aria-labelledby={editsId}>
          <h4 id={editsId}>{t('launchesReviewEdits')}</h4>
          {edits.link && (
            <div>
              <Checkbox
                label={t('launchesReviewKeepUrl')}
                checked={keep.link}
                disabled={disabled}
                onChange={link => setKeep(current => ({ ...current, link }))}
              />
              <p>{edits.link.value}</p>
            </div>
          )}
          {edits.names.length > 0 && edits.fits && (
            <div>
              <Checkbox
                label={t('launchesReviewKeepNames')}
                checked={keep.names}
                disabled={disabled}
                onChange={names => setKeep(current => ({ ...current, names }))}
              />
              {edits.names.map(row => (
                <p key={row.ordinal}>{`${row.ordinal}. ${row.value}`}</p>
              ))}
            </div>
          )}
          {(!edits.fits && edits.names.length > 0) || edits.catalogUrl ? (
            <Alert
              color="warning"
              icon={<TriangleAlert size={ICON_SIZE} strokeWidth={ICON_STROKE} />}
            >
              {!edits.fits &&
                edits.names.map(row => <p key={row.ordinal}>{`${row.ordinal}. ${row.value}`}</p>)}
              {!edits.fits && edits.names.length > 0 && <p>{t('launchesReviewNamesLeft')}</p>}
              {edits.catalogUrl && <p>{t('launchesReviewCatalogUrlLeft')}</p>}
            </Alert>
          ) : null}
        </section>
      )}
      <div className="launch-change-review-footer">
        <p>{t('launchesReviewHistory')}</p>
        <div className="launch-change-review-actions">
          <Button variant="ghost" disabled={disabled} onClick={onCancel}>
            {t('launchesReviewBack')}
          </Button>
          <Button
            color="primary"
            variant="solid"
            disabled={disabled}
            onClick={() => onConfirm(launchCarriedOverrides(edits, keep))}
          >
            {t('launchesReviewConfirm')}
          </Button>
        </div>
      </div>
    </Card>
  );
}
