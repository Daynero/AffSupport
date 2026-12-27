import { ROLE_PERMISSIONS } from '@video-compressor/shared';
import { useEffect, useState } from 'react';
import { Button } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { alsoFor, besideList, newsFor, type NewsWorld } from '../../updates/whats-new/news';
import { newsVersion } from '../../updates/whats-new/news-version';
import { WhatsNew } from '../../updates/whats-new/WhatsNew';

/** `#lang=en&space=0&update=1&closed=1` opens a state of the screen. */
export default function WhatsNewDemoPage() {
  const [asked] = useState(() => new URLSearchParams(window.location.hash.slice(1)));
  const { language, setLanguage } = useI18n();
  const [open, setOpen] = useState(asked.get('closed') !== '1');
  const lang = asked.get('lang');
  useEffect(() => {
    if ((lang === 'uk' || lang === 'en') && lang !== language) setLanguage(lang);
  }, [lang, language, setLanguage]);
  const hasSpace = asked.get('space') !== '0';
  const close = () => setOpen(false);
  const world: NewsWorld = {
    locked: () => false,
    can: () => true,
    paid: true,
    built: feature => feature !== 'sidePanel' || besideList(),
    spaces: hasSpace
      ? [{ id: 'demo', storageBackend: 'r2', permissions: ROLE_PERMISSIONS.owner }]
      : []
  };
  return (
    <main className="page-container">
      <Button color="primary" onClick={() => setOpen(true)}>
        {language === 'uk' ? 'Що нового' : 'What’s new'}
      </Button>
      {open && (
        <WhatsNew
          version={newsVersion()}
          items={newsFor(world)}
          also={alsoFor(world)}
          hasSpace={hasSpace}
          onClose={close}
          onTry={close}
          onUpdate={asked.get('update') === '1' ? close : undefined}
        />
      )}
    </main>
  );
}
