import { useEffect, useState, type FormEvent } from 'react';
import { ArrowRight, Check, Pencil, Undo2 } from 'lucide-react';
import { landingHref, type LandingLink } from '@video-compressor/shared';
import { ICON_STROKE } from '../components/icons';
import { Badge, Button, IconButton, Input } from '../components/ui/index';
import { useI18n } from '../i18n';
import type { ScreenRect } from './media';

const ICON = { size: 18, strokeWidth: ICON_STROKE, 'aria-hidden': true } as const;
/** Time for the pointer to come from the link over to its button. */
const LEAVE_MS = 400;
const WIDTH = 360;
const HEIGHT = 48;

/** The value, and for a moment what it was before it went; as long as `held`, no other. */
export function useLinger<T>(value: T | null, held: boolean): T | null {
  const [shown, setShown] = useState(value);
  useEffect(() => {
    if (held) return;
    if (value) {
      setShown(value);
      return;
    }
    const timer = window.setTimeout(() => setShown(null), LEAVE_MS);
    return () => window.clearTimeout(timer);
  }, [value, held]);
  return shown;
}

/** Everything of a link that the buttons beside it need. */
export interface ShownLink {
  link: LandingLink;
  /** The address as it is now. */
  href: string;
  /** The name of the page it opens. */
  title: string | null;
  broken: boolean;
}

/** Where a link leads, and its address (097). A click on the link itself edits its words. */
export function LinkTools({
  shown,
  rect,
  stage,
  onHeld,
  onOpen,
  onAddress
}: {
  shown: ShownLink;
  rect: ScreenRect;
  stage: { width: number; height: number };
  /** The pointer is on the buttons, or the address is being typed: they must stay. */
  onHeld: (held: boolean) => void;
  onOpen: () => void;
  /** null puts back the address it came with. */
  onAddress: (href: string | null) => void;
}) {
  const { t } = useI18n();
  const { link, href, title, broken } = shown;
  const [over, setOver] = useState(false);
  const [typed, setTyped] = useState<string | null>(null);
  const held = over || typed !== null;
  useEffect(() => {
    onHeld(held);
  }, [held, onHeld]);
  useEffect(() => () => onHeld(false), [onHeld]);

  const good = typed === null ? null : landingHref(typed);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (good === null) return;
    setTyped(null);
    if (good !== href) onAddress(good);
  };
  const below = rect.top + rect.height;
  return (
    <div
      className="landing-editor-link"
      role="group"
      aria-label={t('landingEditorLink')}
      // Beside the link, never over its words.
      style={{
        left: Math.max(0, Math.min(rect.left, stage.width - WIDTH)),
        top: below + HEIGHT <= stage.height ? below : Math.max(0, rect.top - HEIGHT),
        maxWidth: WIDTH
      }}
      onPointerEnter={() => setOver(true)}
      onPointerLeave={() => setOver(false)}
      onFocus={() => setOver(true)}
      onBlur={() => setOver(false)}
    >
      {typed !== null ? (
        <form
          className="landing-editor-plate"
          onSubmit={submit}
          onKeyDown={event => {
            if (event.key === 'Escape') setTyped(null);
          }}
        >
          <Input
            size="sm"
            autoFocus
            value={typed}
            invalid={good === null}
            aria-label={t('landingEditorAddress')}
            placeholder={t('landingEditorAddress')}
            maxLength={2000}
            onChange={event => setTyped(event.target.value)}
          />
          <IconButton
            size="sm"
            type="submit"
            label={t(good === null ? 'landingEditorBadAddress' : 'landingEditorSaveAddress')}
            disabled={good === null}
          >
            <Check {...ICON} />
          </IconButton>
        </form>
      ) : (
        <div className="landing-editor-plate">
          {title !== null ? (
            <Button
              size="sm"
              variant="ghost"
              color="neutral"
              trailing={<ArrowRight {...ICON} />}
              onClick={onOpen}
            >
              {title}
            </Button>
          ) : (
            <span className="landing-editor-address" title={href}>
              {href || t('landingEditorNoAddress')}
            </span>
          )}
          {broken && (
            <Badge size="sm" color="warning">
              {t('landingEditorNoSuchPage')}
            </Badge>
          )}
          {link.via !== 'frame' && (
            <IconButton
              size="sm"
              label={t('landingEditorChangeAddress')}
              onClick={() => setTyped(href)}
            >
              <Pencil {...ICON} />
            </IconButton>
          )}
          {href !== link.href && (
            <IconButton size="sm" label={t('landingEditorReset')} onClick={() => onAddress(null)}>
              <Undo2 {...ICON} />
            </IconButton>
          )}
        </div>
      )}
    </div>
  );
}
