import { useRef, useState, type ReactNode } from 'react';
import { Copy, Mail, MessageCircle, Send } from 'lucide-react';
import type { AdminContact, TariffContactChannel } from '@video-compressor/shared';
import {
  Button,
  Link,
  Popover,
  type UiColor,
  type UiSize,
  type UiVariant
} from '../../components/ui/index';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { useToasts } from '../../components/toast';
import { billingRoute, type BillingRoute } from '../../billing/route';
import { useI18n, type TranslationKey } from '../../i18n';
import { useBillingOpen } from '../../lib/billing-open';
import { navigateTo } from '../../lib/navigation';
import { contactLinks, copyText } from './contactLinks';

/**
 * «Написати адміністратору» (034, US7.2).
 *
 * One button; the choice of where to write lives under it, because the person
 * picks a channel once and the screen should not carry three equal buttons for
 * it. Telegram and mail appear only when the administrator has set them; the
 * copy line is always there, so the button never opens onto nothing.
 *
 * Choosing any of the three is the request (US7.3): `onContact` records it,
 * with no separate "send" step.
 */
export function ContactAdminButton({
  contact,
  message,
  subject,
  label,
  onContact,
  color = 'primary',
  variant = 'solid',
  size = 'md',
  icon = true,
  className,
  directTelegram = false,
  buy = null,
  buyLabel = 'billingToPlan'
}: {
  contact: AdminContact | null | undefined;
  /** The text the administrator receives, already in the reader's language. */
  message: string;
  subject: string;
  label?: ReactNode;
  onContact?: (channel: TariffContactChannel) => void;
  color?: UiColor;
  variant?: UiVariant;
  size?: UiSize;
  icon?: boolean;
  className?: string;
  /** Open the prepared Telegram draft directly instead of the channel picker. */
  directTelegram?: boolean;
  /**
   * Where the same thing is paid for (099). While paying is open the button goes there and writes
   * to nobody; null for a person who cannot pay for it — an administrator of another's space.
   */
  buy?: BillingRoute | null;
  buyLabel?: TranslationKey;
}) {
  const { t } = useI18n();
  const paying = useBillingOpen();
  const { push } = useToasts();
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const links = contactLinks(contact, message, subject);

  const chosen = (channel: TariffContactChannel) => {
    onContact?.(channel);
    setOpen(false);
  };

  const copy = async () => {
    const copied = await copyText(message);
    push({
      tone: copied ? 'success' : 'error',
      text: t(copied ? 'tariffContactCopied' : 'tariffContactCopyFailed')
    });
    chosen('copy');
  };

  if (paying && buy)
    return (
      <Button
        color={color}
        variant={variant}
        size={size}
        className={className}
        onClick={() => navigateTo(billingRoute(buy))}
      >
        {t(buyLabel)}
      </Button>
    );

  return (
    <>
      <Button
        ref={anchor}
        color={color}
        variant={variant}
        size={size}
        className={className}
        aria-haspopup={directTelegram && links.telegram ? undefined : 'dialog'}
        aria-expanded={directTelegram && links.telegram ? undefined : open}
        leading={icon ? <MessageCircle size={ICON_SIZE} strokeWidth={ICON_STROKE} /> : undefined}
        onClick={() => {
          if (directTelegram && links.telegram) {
            window.open(links.telegram, '_blank', 'noopener,noreferrer');
            onContact?.('telegram');
            return;
          }
          setOpen(current => !current);
        }}
      >
        {label ?? t('tariffContactAdmin')}
      </Button>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchor={anchor}
        placement="bottom-start"
        label={t('tariffContactChoose')}
        className="tariff-contact-popover"
      >
        <div className="flex flex-col gap-1">
          {links.telegram && (
            <Link
              variant="standalone"
              href={links.telegram}
              target="_blank"
              rel="noopener noreferrer"
              leading={<Send size={ICON_SIZE} strokeWidth={ICON_STROKE} />}
              onClick={() => chosen('telegram')}
            >
              {t('tariffContactTelegram')}
            </Link>
          )}
          {links.email && (
            <Link
              variant="standalone"
              href={links.email}
              leading={<Mail size={ICON_SIZE} strokeWidth={ICON_STROKE} />}
              onClick={() => chosen('email')}
            >
              {t('tariffContactEmail')}
            </Link>
          )}
          <Button
            variant="ghost"
            size="sm"
            className="justify-start"
            leading={<Copy size={ICON_SIZE} strokeWidth={ICON_STROKE} />}
            onClick={() => void copy()}
          >
            {t('tariffContactCopy')}
          </Button>
        </div>
        <p className="tariff-contact-message text-caption text-ink-muted prose">{message}</p>
      </Popover>
    </>
  );
}
