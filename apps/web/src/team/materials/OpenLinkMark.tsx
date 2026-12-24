import { Link2 } from 'lucide-react';
import { ICON_STROKE } from '../../components/icons';
import { useI18n } from '../../i18n';
import { useOpenLinks } from './openLinks';

/** A file's quiet mark while a public link to it opens. `worded` where there is room to say it. */
export function OpenLinkMark({
  teamId,
  id,
  worded = false
}: {
  teamId: string;
  id: string;
  worded?: boolean;
}) {
  const { t } = useI18n();
  const { open } = useOpenLinks(teamId, id);
  if (open === 0) return null;
  const label = t('openLinkMark');
  const icon = <Link2 size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />;
  return worded ? (
    <span className="open-link-mark">
      {icon}
      {label}
    </span>
  ) : (
    <span className="open-link-mark" role="img" aria-label={label} title={label}>
      {icon}
    </span>
  );
}
