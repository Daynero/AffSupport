import { useEffect } from 'react';
import { Badge, uiClasses } from './components/ui/index';
import { useI18n, type TranslationKey } from './i18n';
import { isProtected } from './lib/feature-flags';
import { internalLink } from './lib/navigation';
import { CopyLinkButton } from './public/CopyLinkButton';
import { PlanCardsCompact } from './public/PlanCards';
import { HOME_FAQ, PublicFaq } from './public/PublicFaq';
import { PublicShell } from './public/PublicShell';
import { ProductShot } from './public/ProductShot';

const FEATURES: ReadonlyArray<{
  id: string;
  file: string;
  title: TranslationKey;
  text: TranslationKey;
  alt: TranslationKey;
}> = [
  {
    id: 'video',
    file: 'shot-video.webp',
    title: 'publicFeatureVideoTitle',
    text: 'publicFeatureVideoText',
    alt: 'publicFeatureVideoShotAlt'
  },
  {
    id: 'studio',
    file: 'shot-studio.webp',
    title: 'publicFeatureStudioTitle',
    text: 'publicFeatureStudioText',
    alt: 'publicFeatureStudioShotAlt'
  },
  {
    id: 'space',
    file: 'shot-space.webp',
    title: 'publicFeatureSpaceTitle',
    text: 'publicFeatureSpaceText',
    alt: 'publicFeatureSpaceShotAlt'
  }
];

const STEPS: ReadonlyArray<TranslationKey> = ['publicStep1', 'publicStep2', 'publicStep3'];
const FILES: ReadonlyArray<TranslationKey> = ['publicFiles1', 'publicFiles2', 'publicFiles3'];

/**
 * The open home page (093, W2): what Soty does, how to start, where the files are, the plans
 * in short and the questions. It needs no session and imports nothing from the team space.
 */
export default function PublicHomePage() {
  const { t } = useI18n();

  // An in-app move to "/#features" arrives without the browser's own jump to the fragment.
  useEffect(() => {
    const id = decodeURIComponent(location.hash.slice(1));
    if (id) document.getElementById(id)?.scrollIntoView();
  }, []);

  const primary = (path: string, label: TranslationKey) => (
    <a
      className={uiClasses('button', { color: 'primary', variant: 'solid', size: 'lg' })}
      href={path}
      onClick={event => internalLink(event, path)}
    >
      {t(label)}
    </a>
  );
  const quiet = (path: string, label: TranslationKey) => (
    <a
      className={uiClasses('button', { color: 'neutral', variant: 'outline', size: 'lg' })}
      href={path}
      onClick={event => internalLink(event, path)}
    >
      {t(label)}
    </a>
  );

  return (
    <PublicShell page="home">
      <section className="public-hero-grid" aria-labelledby="public-home-title">
        <div className="public-lede">
          <p className="public-eyebrow-line">{t('publicHomeEyebrow')}</p>
          <h1 id="public-home-title">{t('publicHomeTitle')}</h1>
          <p className="public-lede-text">{t('publicHomeDescription')}</p>
          <div className="public-actions public-desktop-only">
            {primary('/login', 'publicHomeSignIn')}
            {quiet('/pricing', 'publicHomePricing')}
          </div>
          <div className="public-phone-only">
            <p className="public-phone-hint">{t('publicHomeMobileHint')}</p>
            <div className="public-actions">
              <CopyLinkButton />
              {quiet('/login', 'publicHomeSignIn')}
            </div>
          </div>
          <p className="public-platforms">{t('publicHomePlatforms')}</p>
        </div>
        {/* 1600 x 1000, taken from the beta by hand (public/landing/shot-hero.webp). */}
        <ProductShot
          file="shot-hero.webp"
          width={1600}
          height={1000}
          alt={t('publicHeroShotAlt')}
          variant="hero"
          priority
        />
      </section>

      <section className="public-block" id="features" aria-labelledby="public-features-title">
        <h2 id="public-features-title">{t('publicFeaturesTitle')}</h2>
        <ul className="public-cards">
          {FEATURES.map(feature => (
            <li key={feature.id} className="public-card">
              {/* 1200 x 750 each (public/landing/shot-video|studio|space.webp). */}
              <ProductShot
                file={feature.file}
                width={1200}
                height={750}
                alt={t(feature.alt)}
                variant="card"
              />
              <h3>
                {t(feature.title)}
                {/* The Studio still opens behind «still in development» (lib/feature-flags):
                    while that gate stands, the page says so. The two go away together. */}
                {feature.id === 'studio' && isProtected('studio') && (
                  <Badge color="primary" variant="soft" size="xs">
                    {t('betaBadge')}
                  </Badge>
                )}
              </h3>
              <p>{t(feature.text)}</p>
            </li>
          ))}
        </ul>
      </section>

      <section className="public-block" aria-labelledby="public-steps-title">
        <h2 id="public-steps-title">{t('publicStepsTitle')}</h2>
        <ol className="public-steps">
          {STEPS.map(step => (
            <li key={step} className="public-step">
              {t(step)}
            </li>
          ))}
        </ol>
        <a
          className="public-more"
          href="/install"
          onClick={event => internalLink(event, '/install')}
        >
          {t('publicStepsInstallLink')}
        </a>
      </section>

      <section className="public-block" aria-labelledby="public-files-title">
        <h2 id="public-files-title">{t('publicFilesTitle')}</h2>
        <ul className="public-facts">
          {FILES.map(fact => (
            <li key={fact}>{t(fact)}</li>
          ))}
        </ul>
      </section>

      <section className="public-block" aria-labelledby="public-plans-title">
        <h2 id="public-plans-title">{t('publicPlansTitle')}</h2>
        <p className="public-block-lead">{t('publicPlansLead')}</p>
        <PlanCardsCompact />
        <a
          className="public-more"
          href="/pricing"
          onClick={event => internalLink(event, '/pricing')}
        >
          {t('publicPlansAll')}
        </a>
      </section>

      <PublicFaq entries={HOME_FAQ} />
    </PublicShell>
  );
}
