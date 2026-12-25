import type { ReactNode } from 'react';
import { Checkbox, Switch } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { publicationStart } from './publicationTime';
import { usePublicationTime } from './publicationTimeStore';
/** Kill switch for deferred video-link publication. 1.4.2 shipped it as false after
 * production lost deferred links; 1.4.3 fixed the causes and turned it back on.
 * While false, no surface offers the switch and launches publish immediately. */
export const CATALOG_DEFERRED_PUBLICATION_AVAILABLE = true;

export function CatalogPublicationSchedule({
  enabled,
  disabled,
  time,
  zone,
  onChange,
  children,
  media = 'video'
}: {
  /** 062: an image catalog schedules its pictures, not a video link. */
  media?: 'video' | 'image';
  enabled: boolean;
  disabled: boolean;
  date: string;
  time: string;
  zone: string;
  onChange(enabled: boolean, date: string, time: string): void;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const { preference, setRemember } = usePublicationTime();
  if (!CATALOG_DEFERRED_PUBLICATION_AVAILABLE) return null;
  return (
    <>
      <Switch
        label={t(
          media === 'image' ? 'catalogPublicationDelayedImages' : 'catalogPublicationDelayed'
        )}
        checked={enabled}
        disabled={disabled}
        onChange={enabled => {
          // Switched on, the day is never one that has passed: the remembered time today or
          // tomorrow, else an hour from now (owner, 2026-12-20).
          const start = publicationStart(preference, zone || 'Europe/Kyiv');
          onChange(enabled, enabled ? start.date : '', enabled ? start.time : time);
        }}
      />
      {enabled && (
        <div
          className="catalog-publication-controls"
          role="group"
          aria-label={t('catalogPublicationDate')}
        >
          {children}
          <Checkbox
            className="catalog-publication-remember"
            label={t('catalogPublicationRememberTime')}
            checked={preference.remember}
            disabled={disabled}
            onChange={remember => setRemember(remember, time)}
          />
        </div>
      )}
    </>
  );
}
