import { PRODUCT_VERSION } from '@video-compressor/shared';
import { useEffect, useState } from 'react';
import { Button } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { newsFor } from '../../updates/whats-new/news';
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
  return (
    <main className="page-container">
      <Button color="primary" onClick={() => setOpen(true)}>
        {language === 'uk' ? 'Що нового' : 'What’s new'}
      </Button>
      {open && (
        <WhatsNew
          version={PRODUCT_VERSION}
          items={newsFor({ locked: () => false, can: () => true }, hasSpace)}
          hasSpace={hasSpace}
          onClose={close}
          onTry={close}
          onUpdate={asked.get('update') === '1' ? close : undefined}
        />
      )}
    </main>
  );
}
