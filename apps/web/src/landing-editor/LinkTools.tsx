import { useEffect, useState, type FormEvent } from 'react';
import { ArrowRight, Check, Pencil, Undo2 } from 'lucide-react';
import { landingAddress, type LandingLink, type LandingSite } from '@video-compressor/shared';
import { ICON_STROKE } from '../components/icons';
import { Badge, Button, IconButton, Input } from '../components/ui/index';
import { useI18n } from '../i18n';
import { linkTop, type ScreenRect } from './media';

const ICON = { size: 18, strokeWidth: ICON_STROKE, 'aria-hidden': true } as const;
/** Time for the pointer to come from the link over to its button. */
const LEAVE_MS = 400;
const WIDTH = 360;
/** The field of an address: a tracker's is long, and its start is what tells it apart. */
const TYPING_WIDTH = 560;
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
  site,
  shown,
  rect,
  rows,
  stage,
  onHeld,
  onOpen,
  onAddress
}: {
  site: LandingSite;
  shown: ShownLink;
  rect: ScreenRect;
  /** The buttons of the pictures: these must stay free. */
  rows: readonly ScreenRect[];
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

  const address = typed === null ? null : landingAddress(site, link.page, typed);
  const good = address?.href ?? null;
  const bad =
    address?.refused === 'outside' ? 'landingEditorOutsideAddress' : 'landingEditorBadAddress';
  // Said before it is written: the scheme was put in for the person.
  const note = !address
    ? null
    : address.href === undefined
      ? t(bad)
      : address.href !== typed?.trim()
        ? t('landingEditorAddressBecomes', { address: address.href })
        : null;
  /** The field goes away with its focus, and no blur or leave says so. */
  const close = () => {
    setTyped(null);
    setOver(false);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (good === null) return;
    close();
    if (good !== href) onAddress(good);
  };
  // The line under the field has its place from the start.
  const tall = typed === null ? HEIGHT : 2 * HEIGHT;
  const wide = typed === null ? WIDTH : Math.min(TYPING_WIDTH, stage.width);
  const left = Math.max(0, Math.min(rect.left, stage.width - wide));
  return (
    <div
      className="landing-editor-link"
      role="group"
      aria-label={t('landingEditorLink')}
      // Beside the link, never over its words.
      style={{
        left,
        top: linkTop(rect, { left, width: wide, height: tall }, stage, rows),
        width: typed === null ? undefined : wide,
        maxWidth: wide
      }}
      onPointerEnter={() => setOver(true)}
      onPointerLeave={() => setOver(false)}
      onFocus={() => setOver(true)}
      onBlur={() => setOver(false)}
    >
      {typed !== null ? (
        <form
          onSubmit={submit}
          onKeyDown={event => {
            if (event.key === 'Escape') close();
          }}
        >
          <div className="landing-editor-plate">
            <Input
              size="sm"
              autoFocus
              value={typed}
              invalid={good === null}
              aria-label={t('landingEditorAddress')}
              placeholder={t('landingEditorAddress')}
              maxLength={2000}
              onChange={event => setTyped(event.target.value)}
              // All of it chosen, for a paste; backwards, so its start stays in sight.
              onFocus={({ target }) => {
                target.setSelectionRange(0, target.value.length, 'backward');
                target.scrollLeft = 0;
              }}
            />
            <IconButton
              size="sm"
              type="submit"
              label={t(good === null ? bad : 'landingEditorSaveAddress')}
              disabled={good === null}
            >
              <Check {...ICON} />
            </IconButton>
          </div>
          <div role="status">
            {note !== null && (
              <small className="landing-editor-plate landing-editor-becomes">{note}</small>
            )}
          </div>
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
