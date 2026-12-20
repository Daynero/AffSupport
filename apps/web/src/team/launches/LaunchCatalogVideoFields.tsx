import { useState } from 'react';
import { CATALOG_DEFERRED_PUBLICATION_AVAILABLE } from '../product-catalog/CatalogPublicationSchedule';
import { parseLaunchCatalogVideoConfig, type LaunchCatalogConfig } from '@video-compressor/shared';
import { useI18n } from '../../i18n';
import {
  CatalogCreationVideoFields,
  type CatalogCreationVideoDraft
} from '../product-catalog/CatalogCreationVideoFields';
import { resolveCatalogPublicationDraft } from '../product-catalog/catalogPublicationDraft';
import { launchPublicationTimePassed } from './launchPublicationTiming';
import { launchBrowserTimezone } from './launchTimezone';
import {
  rememberedPublicationDraft,
  type RememberedPublication
} from '../product-catalog/catalogPreferences';
import { usePublicationTime } from '../product-catalog/publicationTimeStore';
export function LaunchCatalogVideoFields({
  value,
  onChange,
  disabled,
  part = 'all',
  creativeCopies,
  media,
  attempted = false,
  remembered = null
}: {
  /** The time this person used last: switching «later» on starts from it, not from «in an hour». */
  remembered?: RememberedPublication | null;
  /** Generate was pressed: a schedule left without a date says so instead of nothing. */
  attempted?: boolean;
  /** 062: images schedule their pictures; the switch says so. */
  media?: 'video' | 'image';
  /** 062: copies per video when the Launch has several. */
  creativeCopies?: readonly number[];
  value: LaunchCatalogConfig;
  onChange(value: LaunchCatalogConfig): void;
  disabled: boolean;
  part?: 'all' | 'variations' | 'publication';
}) {
  const { t } = useI18n();
  // The field may be empty while typing; the stored count is a number, so the empty text
  // lives here until the field is left (CatalogCreationVideoFields fills it back in).
  const [emptyCount, setEmptyCount] = useState(false);
  const publication = value.videoPublication;
  const scheduled = publication?.mode === 'scheduled' ? publication : null;
  const local = scheduled?.localDateTime ?? '';
  const [date = '', time = '12:00'] = local.split('T');
  const { preference } = usePublicationTime();
  const fallback = scheduled
    ? null
    : rememberedPublicationDraft(remembered, Date.now(), preference);
  const draft: CatalogCreationVideoDraft = {
    variationCount: emptyCount ? '' : String(value.videoVariationCount ?? 1),
    delayed: Boolean(scheduled),
    date: fallback?.date ?? date,
    time: fallback?.time ?? time,
    zone: scheduled?.timeZone ?? fallback?.zone ?? (launchBrowserTimezone() || 'Europe/Kyiv')
  };
  // A stored proof determines the fold occurrence; never silently switch offsets.
  if (scheduled?.resolvedOffset) {
    for (const choice of ['earlier', 'later'] as const) {
      try {
        const result = resolveCatalogPublicationDraft(
          { localDateTime: local, timeZone: draft.zone, choice },
          0
        );
        if (
          result.kind === 'resolved' &&
          result.publication.resolvedOffset === scheduled.resolvedOffset
        ) {
          draft.occurrence = choice;
          break;
        }
      } catch {
        /* Incomplete drafts remain editable. */
      }
    }
  }
  const update = (next: CatalogCreationVideoDraft) => {
    setEmptyCount(next.variationCount === '');
    let videoPublication: NonNullable<LaunchCatalogConfig['videoPublication']> = {
      mode: 'immediate'
    };
    if (next.delayed) {
      const localDateTime = `${next.date}T${next.time}`;
      videoPublication = {
        mode: 'scheduled',
        localDateTime,
        timeZone: next.zone,
        resolvedOffset: '',
        dueAt: ''
      };
      try {
        const resolved = resolveCatalogPublicationDraft(
          { localDateTime, timeZone: next.zone, choice: next.occurrence },
          Date.now()
        );
        if (resolved.kind === 'resolved') videoPublication = resolved.publication;
      } catch {
        /* Full generation validation exposes the incomplete proof. */
      }
    }
    onChange({
      ...value,
      catalogVideoProtocolVersion: 1,
      videoVariationCount: !value.restitchEnabled
        ? 1
        : next.variationCount === ''
          ? (value.videoVariationCount ?? 1)
          : Number(next.variationCount),
      videoPublication
    });
  };
  const invalid =
    value.catalogVideoProtocolVersion === 1 &&
    parseLaunchCatalogVideoConfig(
      { ...value, productCount: 400, restitchEnabled: false, videoVariationCount: 1 },
      true
    ) === null;
  const error =
    part === 'variations' || !CATALOG_DEFERRED_PUBLICATION_AVAILABLE
      ? null
      : launchPublicationTimePassed(value)
        ? 'catalogPublicationTimePassed'
        : invalid && scheduled && (attempted || local !== 'T12:00')
          ? 'catalogPublicationInvalid'
          : null;
  return (
    <>
      <CatalogCreationVideoFields
        part={part}
        value={draft}
        onChange={update}
        restitch={value.restitchEnabled}
        productCount={value.productCount}
        disabled={disabled}
        creativeCopies={creativeCopies}
        media={media}
      />
      {error && (
        <div className="ui-field launch-publication-error">
          <p className="ui-field-error" role="alert">
            {t(error)}
          </p>
        </div>
      )}
    </>
  );
}
