import { uiClasses } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { internalLink } from '../../lib/navigation';
import { spaceRouteFor } from '../SpaceSettingsLink';

/** Where whoever runs the pool gives more: the general settings of the space. */
export function PoolSettingsLink({ teamId, size = 'sm' }: { teamId: string; size?: 'sm' | 'md' }) {
  const { t } = useI18n();
  const href = spaceRouteFor(teamId, { kind: 'settings', tab: 'general' });
  return (
    <a
      className={uiClasses('button', { color: 'neutral', variant: 'outline', size })}
      href={href}
      onClick={event => internalLink(event, href)}
    >
      {t('teamSpaceSettings')}
    </a>
  );
}
