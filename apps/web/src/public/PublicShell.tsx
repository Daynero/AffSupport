import { useEffect, type ReactNode, type Ref } from 'react';
import { useOptionalAuth } from '../auth/AuthContext';
import { EnvironmentBadge } from '../components/EnvironmentBadge';
import { LanguageSwitch } from '../components/LanguageSwitch';
import { SotyLogo } from '../components/SotyLogo';
import { uiClasses } from '../components/ui/index';
import { useI18n, type TranslationKey } from '../i18n';
import { internalLink } from '../lib/navigation';
import { useRootMark } from '../lib/root-mark';
import { supportEmail } from '../lib/support';
import { sectionLink } from './section-link';
// The sheet lives in the soty layer through its wrapper; imported here it ships with the
// open pages' chunk and not with the entry stylesheet.
import '../styles/public-landing.lazy.css';

export type PublicPage = 'home' | 'pricing' | 'install';

/** Sets the tab title and the page description, as the home page always has. */
function usePublicMeta(titleKey: TranslationKey, descriptionKey: TranslationKey) {
  const { t } = useI18n();
  useEffect(() => {
    document.title = t(titleKey);
    document.querySelector('meta[name="description"]')?.setAttribute('content', t(descriptionKey));
  }, [t, titleKey, descriptionKey]);
}

const META: Record<PublicPage, { title: TranslationKey; description: TranslationKey }> = {
  home: { title: 'pageTitleHome', description: 'publicHomeDescription' },
  pricing: { title: 'pageTitlePricing', description: 'publicPlansLead' },
  install: { title: 'pageTitleInstall', description: 'localAppDialogBody' }
};

/**
 * The frame every open page shares: the bar, the footer and the page's own address in the
 * tab. It imports nothing from the team space, so a guest never downloads it (093, FR-005).
 */
/** Where a person who is signed in goes from here. */
const SPACES_LOBBY = '/team?all=1';

export function PublicShell({
  page,
  mini,
  children
}: {
  page: PublicPage;
  /** The home page's second way in, in the bar: the page shows it once the first is gone. */
  mini?: Ref<HTMLAnchorElement>;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const signedIn = Boolean(useOptionalAuth()?.session);
  const entry = signedIn ? SPACES_LOBBY : '/login';
  useRootMark('publicHome');
  usePublicMeta(META[page].title, META[page].description);

  const link = (path: string, label: TranslationKey, current?: boolean) => (
    <a
      className="public-nav-link"
      href={path}
      aria-current={current ? 'page' : undefined}
      onClick={event => internalLink(event, path)}
    >
      {t(label)}
    </a>
  );

  /** A part of the home page: a glide when it is open, a move to it from the other pages. */
  const part = (id: string, label: TranslationKey, className?: string) => (
    <a
      className={className}
      href={`/#${id}`}
      onClick={event => (page === 'home' ? sectionLink(event, id) : internalLink(event, `/#${id}`))}
    >
      {t(label)}
    </a>
  );

  return (
    <div className={`public-site${page === 'home' ? ' is-home' : ''}`}>
      <header className="public-nav">
        <div className="public-nav-brand">
          <a
            className="public-nav-logo"
            href="/"
            aria-label={t('backToSoty')}
            onClick={event => internalLink(event, '/')}
          >
            <SotyLogo name="Soty" />
          </a>
          {/* Beside the mark, as on sign-in; the mark it sets hides the floating copy. */}
          <EnvironmentBadge placement="bar" />
        </div>
        <nav className="public-nav-links" aria-label={t('publicNavLabel')}>
          {part('tools', 'publicNavTools', 'public-nav-link')}
          {part('space', 'publicNavSpace', 'public-nav-link')}
          {page !== 'home' && link('/pricing', 'publicNavPricing', page === 'pricing')}
          {page !== 'home' && link('/install', 'publicNavInstall', page === 'install')}
        </nav>
        <div className="public-nav-tools">
          {mini && (
            <a
              ref={mini}
              className={uiClasses('button', {
                color: 'primary',
                variant: 'solid',
                size: 'md',
                className: 'hive-mini'
              })}
              href="/login"
              inert
              onClick={event => internalLink(event, '/login')}
            >
              {t('publicHomeSignIn')}
            </a>
          )}
          <LanguageSwitch />
          <a
            className={uiClasses('button', { color: 'neutral', variant: 'outline', size: 'md' })}
            href={entry}
            onClick={event => internalLink(event, entry)}
          >
            {t(signedIn ? 'publicNavSpaces' : 'publicNavSignIn')}
          </a>
        </div>
      </header>

      <main className="public-main">{children}</main>

      <footer className="public-foot">
        <span>{t('publicHomeFooter')}</span>
        <nav aria-label={t('publicFooterLabel')}>
          <a href="/pricing" onClick={event => internalLink(event, '/pricing')}>
            {t('publicNavPricing')}
          </a>
          <a href="/install" onClick={event => internalLink(event, '/install')}>
            {t('publicNavInstall')}
          </a>
          <a href="/privacy" onClick={event => internalLink(event, '/privacy')}>
            {t('privacyLink')}
          </a>
          <a href="/terms" onClick={event => internalLink(event, '/terms')}>
            {t('termsLink')}
          </a>
          {supportEmail && <a href={`mailto:${supportEmail}`}>{t('publicFooterContact')}</a>}
        </nav>
      </footer>
    </div>
  );
}
