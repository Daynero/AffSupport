import type { CSSProperties, Ref } from 'react';
import {
  AlertTriangle,
  Check,
  Download,
  LoaderCircle,
  PackageOpen,
  PowerOff,
  RefreshCw,
  RotateCw
} from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { Button, type UiColor, type UiVariant } from '../../components/ui/index';
import type { UpdateButtonState } from '../../updates/update-button';
import { buttonHint, buttonLabel } from './words';

type Look = { icon: typeof Check; color: UiColor; variant: UiVariant };

function look(state: UpdateButtonState): Look {
  switch (state.kind) {
    case 'latest':
      return { icon: Check, color: 'neutral', variant: 'ghost' };
    case 'unverified':
      return { icon: RefreshCw, color: 'neutral', variant: 'ghost' };
    case 'available':
      return { icon: Download, color: 'primary', variant: 'soft' };
    case 'ready':
      return {
        icon: state.how === 'native' ? RotateCw : PackageOpen,
        color: 'primary',
        variant: 'solid'
      };
    case 'downloading':
    case 'installing':
      return { icon: LoaderCircle, color: 'neutral', variant: 'soft' };
    case 'failed':
      return { icon: AlertTriangle, color: 'warning', variant: 'soft' };
    case 'offline':
      return { icon: PowerOff, color: 'neutral', variant: 'soft' };
  }
}

/** The header's update button: one state in, one press out. Knows nothing of the bar around it. */
export function UpdateButton({
  state,
  narrow = false,
  onPress,
  ref
}: {
  state: UpdateButtonState;
  narrow?: boolean;
  onPress: () => void;
  ref?: Ref<HTMLButtonElement>;
}) {
  const { icon: Icon, color, variant } = look(state);
  const measured = state.kind === 'downloading' && state.fraction !== null;
  const spinning = state.kind === 'installing' || (state.kind === 'downloading' && !measured);
  return (
    <span
      className="update-button-slot"
      style={measured ? ({ '--update-fraction': state.fraction } as CSSProperties) : undefined}
    >
      <Button
        ref={ref}
        color={color}
        variant={variant}
        className="update-button"
        data-kind={state.kind}
        data-narrow={narrow || undefined}
        aria-label={buttonHint(state)}
        aria-haspopup={state.kind === 'ready' && state.how === 'native' ? undefined : 'dialog'}
        title={buttonHint(state)}
        leading={
          measured ? (
            <span className="update-button-ring" aria-hidden="true" />
          ) : (
            <Icon
              className={spinning ? 'update-button-spin' : undefined}
              size={ICON_SIZE}
              strokeWidth={ICON_STROKE}
              aria-hidden="true"
            />
          )
        }
        onClick={onPress}
      >
        {!narrow && <span className="update-button-text">{buttonLabel(state)}</span>}
      </Button>
      {state.kind === 'available' && <i className="update-button-dot" aria-hidden="true" />}
    </span>
  );
}
