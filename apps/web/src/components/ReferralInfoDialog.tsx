import { useEffect } from 'react';
import { analytics } from '../analytics/service';
import { useAuth } from '../auth/AuthContext';
import { Modal, uiClasses } from './ui/index';
import { useI18n } from '../i18n';
import { internalLink } from '../lib/navigation';
import { loginUrl } from '../lib/redirects';
import { ReferralRules } from './ReferralRules';

/** Where the referral section of the account starts. */
export const REFERRAL_ACCOUNT_PATH = '/account#account-referral-title';

/**
 * What the referral program gives, in a window of its own (one level, nothing nested). Loaded
 * only when the banner is pressed, so the banner itself stays tiny. Nothing from `team/**` is
 * imported: it opens on the public pricing page too.
 */
export default function ReferralInfoDialog({
  onClose,
  cells
}: {
  onClose: () => void;
  cells?: boolean;
}) {
  const { t } = useI18n();
  const { session } = useAuth();
  const target = session ? REFERRAL_ACCOUNT_PATH : loginUrl(REFERRAL_ACCOUNT_PATH);
  // Once per opening, from whichever place opened it (the pricing banner, the profile menu).
  useEffect(() => {
    analytics.track('feature_help_opened', { feature_identifier: 'referral-rules' });
  }, []);
  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      title={t('referralBannerTitle')}
      footer={
        <a
          className={uiClasses('button', { color: 'primary', variant: 'solid', size: 'md' })}
          href={target}
          onClick={event => {
            onClose();
            internalLink(event, target);
          }}
        >
          {t(session ? 'referralDialogCta' : 'referralDialogCtaGuest')}
        </a>
      }
    >
      <ReferralRules cells={cells} />
    </Modal>
  );
}
