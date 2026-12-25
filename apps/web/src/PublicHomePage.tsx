import { useEffect, useRef } from 'react';
import { uiClasses } from './components/ui/index';
import { HiveScene } from './hive/HiveScene';
import { useVisibleCaps } from './hive/gates';
import { homeWords } from './hive/home-words';
import { useI18n } from './i18n';
import { useBillingOpen } from './lib/billing-open';
import { internalLink } from './lib/navigation';
import { pluralRules } from './lib/plural-rules';
import { CopyLinkButton } from './public/CopyLinkButton';
import { PublicFaq, useSharedFaq } from './public/PublicFaq';
import { PublicShell } from './public/PublicShell';
import { sectionLink } from './public/section-link';
import './styles/hive-home.lazy.css';

/**
 * The open home page: the endless wall of what Soty does, the tools and the space at work, the
 * questions and the way in. It needs no session and imports nothing from the team space; the wall
 * and the shows are chunks of their own and never hold back the first screen.
 */
export default function PublicHomePage() {
  const { t, language } = useI18n();
  const words = homeWords[language];
  const { gates, caps, counts } = useVisibleCaps();
  const paying = useBillingOpen();
  const planFaq = useSharedFaq(['plan', paying ? 'getPaid' : 'get']);
  const mini = useRef<HTMLAnchorElement>(null);

  // An in-app move to "/#tools" arrives without the browser's own jump to the fragment.
  useEffect(() => {
    try {
      const id = decodeURIComponent(location.hash.slice(1));
      if (id) document.getElementById(id)?.scrollIntoView();
    } catch {
      // A mangled fragment (`/#%`) names no place: the page stays at its top.
    }
  }, []);

  const many = pluralRules(language).select(counts.open);
  const openWord = many === 'one' ? words.openOne : many === 'few' ? words.openFew : words.openMany;

  /** A phone cannot run Soty: there the same place offers the link to open on a computer. */
  const begin = (
    <div className="hive-cta">
      <a
        className={uiClasses('button', {
          color: 'primary',
          variant: 'solid',
          size: 'xl',
          className: 'hive-wide'
        })}
        href="/login"
        onClick={event => internalLink(event, '/login')}
      >
        {t('publicHomeSignIn')}
      </a>
      <small className="hive-wide">{words.appFor}</small>
      <span className="hive-narrow">
        <CopyLinkButton />
      </span>
      <small className="hive-narrow">{words.onComputer}</small>
    </div>
  );

  return (
    <PublicShell page="home" mini={mini}>
      <HiveScene caps={caps} gates={gates} mini={mini}>
        <h1 id="public-home-title">{words.title}</h1>
        <p>{words.lead}</p>
        {begin}
        <div className="hive-counts">
          <a href="/#tools" data-caps="open" onClick={event => sectionLink(event, 'tools')}>
            <span>
              <b>{counts.open}</b> {openWord}
            </span>
          </a>
          <a href="/#space" data-caps="space" onClick={event => sectionLink(event, 'space')}>
            <span>
              <b>{counts.space}</b> {words.inSpace}
            </span>
          </a>
        </div>
      </HiveScene>

      <PublicFaq
        entries={[
          { id: 'pay', question: words.faqPayQ, answer: words.faqPayA },
          { id: 'why-app', question: words.faqWhyAppQ, answer: words.faqWhyAppA },
          { id: 'windows', question: words.faqWindowsQ, answer: words.faqWindowsA },
          ...planFaq
        ]}
      />

      <div className="hive-end">
        <svg className="hive-net" aria-hidden="true">
          <defs>
            <pattern id="hive-net" width="121.24" height="210" patternUnits="userSpaceOnUse">
              <path d="M60.62 0v35L0 70v70l60.62 35v35M60.62 35l60.62 35v70l-60.62 35" />
            </pattern>
          </defs>
          <rect width="100%" height="100%" fill="url(#hive-net)" />
        </svg>
        {begin}
      </div>
    </PublicShell>
  );
}
