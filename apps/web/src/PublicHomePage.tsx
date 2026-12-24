import { useEffect, useState } from 'react';
import { uiClasses } from './components/ui/index';
import { useI18n } from './i18n';
import { useBillingOpen } from './lib/billing-open';
import { internalLink } from './lib/navigation';
import { CopyLinkButton } from './public/CopyLinkButton';
import { PublicFaq, sharedFaq } from './public/PublicFaq';
import { PublicShell } from './public/PublicShell';
import { sectionLink } from './public/section-link';
import { livePart } from './start/Arrive';
import { HomePlans } from './start/HomePlans';
import { homeWords } from './start/home-words';
import type { ShowTool } from './start/showcase-story';
import { SpaceBlock } from './start/SpaceBlock';
import { SwapTabs } from './start/SwapTabs';
import { TOOL_LOOK, ToolCards } from './start/ToolCards';
import './styles/start-page.lazy.css';

const Showcase = livePart<{ tool: ShowTool }>(() => import('./start/Showcase'));

/** The tools' own backdrop, honeycomb over violet, so that the demo reads as the app. */
const BACKDROP =
  `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='48' height='83.14'%3E%3Cpath d='M24 0v13.86L48 27.7v27.72L24 69.28v13.86M24 13.86 0 27.7v27.72l24 13.86' fill='none' stroke='%23553f9c' stroke-opacity='.3'/%3E%3C/svg%3E"), ` +
  'radial-gradient(1000px 600px at 70% 30%, #2b1d5c, #1d1440)';

const SHOWN: readonly ShowTool[] = [
  'compressor',
  'stitcher',
  'transcription',
  'landing',
  'preview'
];

/**
 * The open home page: the tools at work, what each does, how to start, what a space adds, the
 * plans in short and the questions. It needs no session and imports nothing from the team space;
 * the live demos are chunks of their own and never hold back the first screen.
 */
export default function PublicHomePage() {
  const { t, language } = useI18n();
  const words = homeWords[language];
  const paying = useBillingOpen();
  const [tool, setTool] = useState<ShowTool>('compressor');

  // An in-app move to "/#tools" arrives without the browser's own jump to the fragment.
  useEffect(() => {
    const id = decodeURIComponent(location.hash.slice(1));
    if (id) document.getElementById(id)?.scrollIntoView();
  }, []);

  const start = (look: 'solid' | 'outline') => (
    <a
      className={uiClasses('button', {
        color: look === 'solid' ? 'primary' : 'neutral',
        variant: look,
        size: 'lg',
        className: 'home-wide'
      })}
      href="/login"
      onClick={event => internalLink(event, '/login')}
    >
      {t('publicHomeSignIn')}
    </a>
  );
  /** A phone cannot run Soty: there the same place offers the link to open on a computer. */
  const begin = (
    <>
      <div className="home-cta home-wide">{start('solid')}</div>
      <div className="home-cta home-narrow">
        <CopyLinkButton />
      </div>
    </>
  );
  const paid = (
    <>
      {words.paidBefore}
      <a href="/#space" onClick={event => sectionLink(event, 'space')}>
        {words.paidLink}
      </a>
      {words.paidAfter}
    </>
  );

  return (
    <PublicShell page="home">
      <section className="home-hero" aria-labelledby="public-home-title">
        <div className="home-top">
          <h1 id="public-home-title">{t('publicHomeTitle')}</h1>
          <div className="home-side">
            <p>{t('publicHomeDescription')}</p>
            <div className="home-cta home-wide">
              {start('solid')}
              <small>
                {words.appFor}
                <br />
                {paid}
              </small>
            </div>
            <div className="home-cta home-narrow">
              <CopyLinkButton />
              <small>
                {words.onComputer} {paid}
              </small>
            </div>
          </div>
        </div>
        <div className="home-demo" style={{ background: BACKDROP }}>
          <SwapTabs<ShowTool>
            label={words.demoTabs}
            value={tool}
            onPick={setTool}
            tabs={SHOWN.map(id => ({ id, label: words[id], ...TOOL_LOOK[id] }))}
          >
            <Showcase tool={tool} />
          </SwapTabs>
        </div>
      </section>

      <section className="home-block" id="tools" tabIndex={-1} aria-labelledby="public-tools-title">
        <h2 id="public-tools-title">{words.toolsTitle}</h2>
        <ToolCards />
      </section>

      <section className="home-block" aria-labelledby="public-steps-title">
        <h2 id="public-steps-title">{words.stepsTitle}</h2>
        <ol className="home-steps">
          {(['step1', 'step2', 'step3'] as const).map(step => (
            <li key={step}>
              <b>{words[step]}</b>
              <span>{words[`${step}Text`]}</span>
            </li>
          ))}
        </ol>
        {begin}
      </section>

      <SpaceBlock />

      <section className="home-block" id="plans" tabIndex={-1} aria-labelledby="public-plans-title">
        <h2 id="public-plans-title">{words.plansTitle}</h2>
        <HomePlans
          action={
            <>
              {start('outline')}
              <span className="home-narrow">
                <CopyLinkButton variant="outline" />
              </span>
            </>
          }
        />
        <a className="home-more" href="/pricing" onClick={event => internalLink(event, '/pricing')}>
          {words.plansAll}
        </a>
      </section>

      <PublicFaq
        entries={[
          { id: 'pay', question: words.faqPayQ, answer: words.faqPayA },
          { id: 'why-app', question: words.faqWhyAppQ, answer: words.faqWhyAppA },
          { id: 'windows', question: words.faqWindowsQ, answer: words.faqWindowsA },
          ...sharedFaq(t, ['plan', 'cells', paying ? 'getPaid' : 'get'])
        ]}
      />
      <div className="home-last">{begin}</div>
    </PublicShell>
  );
}
