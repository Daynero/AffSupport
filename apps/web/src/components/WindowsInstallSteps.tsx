import { useI18n } from '../i18n';

/**
 * What Windows shows for an installer without a publisher signature, and the three
 * clicks through it. No team imports: the open /install page will mount it too.
 */
export default function WindowsInstallSteps() {
  const { t, language } = useI18n();
  return (
    <div className="installation-help">
      <p>{t('installWindowsIntro')}</p>
      <img
        className="install-figure"
        src={`/install/windows-smartscreen-${language === 'uk' ? 'uk' : 'en'}.svg`}
        alt={t('installWindowsImageAlt')}
        loading="lazy"
      />
      <ol className="install-steps">
        <li>{t('installWindowsStep1')}</li>
        <li>{t('installWindowsStep2')}</li>
        <li>{t('installWindowsStep3')}</li>
      </ol>
      <p className="platform-install-notice">{t('installWindowsFootnote')}</p>
    </div>
  );
}
