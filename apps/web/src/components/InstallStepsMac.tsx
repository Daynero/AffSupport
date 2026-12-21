import { useI18n } from '../i18n';

/** The three Mac steps; the one source for the install dialog and the onboarding help. */
export function InstallStepsMac() {
  const { t } = useI18n();
  return (
    <ol className="install-steps">
      <li>{t('install1')}</li>
      <li>{t('install2')}</li>
      <li>{t('install3')}</li>
    </ol>
  );
}
