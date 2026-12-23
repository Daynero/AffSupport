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
import { ICON_SIZE, ICON_STROKE } from '../components/icons';
import { Button, type UiColor, type UiVariant } from '../components/ui/index';
import type { UpdateButtonState } from './update-button';
import { useUpdateWords, type UpdateTranslate } from './update-words';
import './update-button.lazy.css';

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

function buttonLabel(state: UpdateButtonState, t: UpdateTranslate): string {
  const version = ('version' in state && state.version) || '';
  switch (state.kind) {
    case 'latest':
      return t('updateButtonLatest');
    case 'unverified':
      return t('updateButtonVersion', { version });
    case 'available':
      if (state.back) return t('updateButtonBack', { version }).trim();
      return t(state.how === 'native' ? 'updateButtonUpdate' : 'updateButtonDownload');
    case 'downloading':
      return state.fraction === null
        ? t('updateButtonDownloading')
        : t('updateButtonProgress', { percent: Math.round(state.fraction * 100) });
    case 'installing':
      return t(state.waiting ? 'updateButtonWaiting' : 'updateButtonInstalling');
    case 'ready':
      return t(state.how === 'native' ? 'updateButtonRestart' : 'updateButtonInstall');
    case 'failed':
      return t('updateButtonFailed');
    case 'offline':
      return t('updateButtonOffline');
  }
}

/** The whole fact for a phone, where the button is only its icon, and for a screen reader. */
function buttonHint(state: UpdateButtonState, t: UpdateTranslate): string {
  const version = ('version' in state && state.version) || '';
  switch (state.kind) {
    case 'latest':
      return t('updateHintLatest', { version });
    case 'unverified':
      return t('updateHintUnverified', { version });
    case 'available':
      return t(state.back ? 'updateHintBack' : 'updateHintAvailable', { version }).trim();
    case 'ready':
      return state.how === 'native'
        ? t('updateHintRestart')
        : t('updateHintInstall', { version }).trim();
    default:
      return buttonLabel(state, t);
  }
}

/** The header's update button: one state in, one press out. Knows nothing of the bar around it. */
export function UpdateButtonView({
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
  const { t } = useUpdateWords();
  const { icon: Icon, color, variant } = look(state);
  const hint = buttonHint(state, t);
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
        aria-label={hint}
        aria-haspopup={state.kind === 'ready' && state.how === 'native' ? undefined : 'dialog'}
        title={hint}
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
        {!narrow && <span className="update-button-text">{buttonLabel(state, t)}</span>}
      </Button>
      {state.kind === 'available' && <i className="update-button-dot" aria-hidden="true" />}
    </span>
  );
}
