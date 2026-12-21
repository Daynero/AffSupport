import { useI18n } from '../i18n';

/**
 * What Windows shows for an installer without a publisher signature, and the way through it.
 * No team imports: the open /install page mounts it too.
 *
 * `compact` is the install window's version: the download is the point there, so the note is
 * two lines beside a small picture. The open page keeps the numbered steps.
 */
export default function WindowsInstallSteps({ compact = false }: { compact?: boolean }) {
  const { t, language } = useI18n();
  const figure = (
    <img
      className="install-figure"
      src={`/install/windows-smartscreen-${language === 'uk' ? 'uk' : 'en'}.svg`}
      alt={t('installWindowsImageAlt')}
      loading="lazy"
    />
  );
  if (compact) {
    return (
      <div className="installation-help install-windows-note">
        {figure}
        <p>
          {t('installWindowsShort')}
          <br />
          {t('installWindowsUnsigned')}
        </p>
      </div>
    );
  }
  return (
    <div className="installation-help">
      <p>{t('installWindowsIntro')}</p>
      {figure}
      <ol className="install-steps">
        <li>{t('installWindowsStep1')}</li>
        <li>{t('installWindowsStep2')}</li>
        <li>{t('installWindowsStep3')}</li>
      </ol>
      <p className="platform-install-notice">{t('installWindowsFootnote')}</p>
    </div>
  );
}
