import { useEffect, useRef, useState } from 'react';
import { Button } from '../components/ui/index';
import { useI18n } from '../i18n';
import { copySiteLink } from '../lib/copy-site-link';

/** Copies the site's address and says so, for a person on a phone who will open it on a computer. */
export function CopyLinkButton({
  variant = 'solid',
  size = 'lg'
}: {
  variant?: 'solid' | 'outline';
  size?: 'md' | 'lg';
}) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    []
  );
  return (
    <span className="public-copy" aria-live="polite">
      <Button
        color={variant === 'solid' ? 'primary' : 'neutral'}
        variant={variant}
        size={size}
        onClick={() => {
          void copySiteLink().then(ok => {
            if (!ok) return;
            setCopied(true);
            if (timer.current) clearTimeout(timer.current);
            timer.current = setTimeout(() => setCopied(false), 3000);
          });
        }}
      >
        {copied ? t('publicLinkCopied') : t('publicCopyLink')}
      </Button>
    </span>
  );
}
