import { useEffect, useRef } from 'react';
import { GripVertical } from 'lucide-react';
import type { LandingStepKey } from '@video-compressor/shared';
import { ICON_STROKE } from '../components/icons';
import { IconButton } from '../components/ui/index';
import { useI18n } from '../i18n';

/** A hand that shakes this little has pressed, not carried. */
const FAR = 4;

const KEYS: Partial<Record<string, LandingStepKey>> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
  Enter: 'drop',
  ' ': 'drop',
  Escape: 'cancel'
};

export interface GripActions {
  /** The pointer, in the pixels of the window. */
  onDrag: (phase: 'move' | 'drop' | 'cancel', x: number, y: number) => void;
  onStep: (key: LandingStepKey) => void;
}

/** The handle a picture is carried by, with a finger, a mouse or the arrows (097). */
export function Grip({
  carried,
  disabled,
  onDrag,
  onStep
}: GripActions & {
  /** It is on its way by the keys. */
  carried: boolean;
  disabled: boolean;
}) {
  const { t } = useI18n();
  const press = useRef<{ x: number; y: number; away: boolean; last: [number, number] } | null>(
    null
  );
  const tell = useRef({ onDrag, onStep, carried });
  tell.current = { onDrag, onStep, carried };

  const end = (phase: 'drop' | 'cancel', x = 0, y = 0) => {
    const was = press.current;
    press.current = null;
    if (was?.away) tell.current.onDrag(phase, x, y);
  };
  /** Its end was not heard: it is let go where it was seen last. */
  const lost = () => end('drop', ...(press.current?.last ?? []));
  const ending = useRef(end);
  ending.current = end;
  // Undo may take the picture away, and its buttons with it.
  useEffect(
    () => () => {
      if (tell.current.carried) tell.current.onStep('cancel');
    },
    []
  );
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !press.current?.away) return;
      event.preventDefault();
      event.stopPropagation();
      ending.current('cancel');
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      ending.current('cancel');
    };
  }, []);

  return (
    <span
      className="landing-editor-grip"
      onPointerDownCapture={event => {
        if (disabled || event.button !== 0) return;
        lost();
        event.currentTarget.setPointerCapture?.(event.pointerId);
        const { clientX: x, clientY: y } = event;
        press.current = { x, y, away: false, last: [x, y] };
      }}
      onPointerMove={event => {
        const from = press.current;
        if (!from) return;
        if (!(event.buttons & 1)) return lost();
        const { clientX: x, clientY: y } = event;
        if (!from.away && Math.hypot(x - from.x, y - from.y) < FAR) return;
        // From where it was pressed: a quick hand is far from there already.
        if (!from.away) onDrag('move', from.x, from.y);
        from.away = true;
        from.last = [x, y];
        onDrag('move', x, y);
      }}
      onPointerUp={event => end('drop', event.clientX, event.clientY)}
      onPointerCancel={() => end('cancel')}
      onLostPointerCapture={lost}
      onKeyDownCapture={event => {
        const key = KEYS[event.key];
        if (!key || disabled || (!carried && (key === 'drop' || key === 'cancel'))) return;
        event.preventDefault();
        event.stopPropagation();
        onStep(key);
      }}
      onBlur={() => carried && onStep('cancel')}
    >
      <IconButton
        size="sm"
        variant="ghost"
        color="neutral"
        label={t('landingEditorMove')}
        title={t('landingEditorMoveKeys')}
        aria-description={t('landingEditorMoveKeys')}
        disabled={disabled}
      >
        <GripVertical size={18} strokeWidth={ICON_STROKE} aria-hidden="true" />
      </IconButton>
    </span>
  );
}
