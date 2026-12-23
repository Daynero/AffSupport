import type { CSSProperties } from 'react';
import { AlertTriangle, Download, PackageOpen, PowerOff, RotateCw, Undo2 } from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../components/icons';
import type { SotyFace } from '../components/SotyPill';
import { pillDot, pillSpinner } from '../components/ui/index';
import type { UpdateButtonState } from './update-button';
import type { UpdateTranslate } from './update-words';

const ICON = { size: ICON_SIZE, strokeWidth: ICON_STROKE, 'aria-hidden': true } as const;

/** What the header's Soty pill says about the update: one state in, one face out (098). */
export function updateFace(state: UpdateButtonState, t: UpdateTranslate): SotyFace {
  const version = state.version ?? '';
  const plain = (text: string, label = text) => ({ text, label });
  switch (state.kind) {
    case 'latest':
      return {
        mark: pillDot('on'),
        ...plain(t('updateButtonVersion', { version }), t('updateHintLatest', { version }))
      };
    // The app answers, so the dot is lit; that the newest version is unknown is for the hint.
    case 'unverified':
      return {
        mark: pillDot('on'),
        ...plain(t('updateButtonVersion', { version }), t('updateHintUnverified', { version }))
      };
    case 'available':
      return {
        tone: 'action',
        mark: state.back
          ? { id: 'back', node: <Undo2 {...ICON} /> }
          : { id: 'download', node: <Download {...ICON} /> },
        ...plain(
          state.back
            ? t('updateButtonBack', { version }).trim()
            : version
              ? t('updateButtonUpdateTo', { version })
              : t('updateButtonUpdate'),
          t(state.back ? 'updateHintBack' : 'updateHintAvailable', { version }).trim()
        )
      };
    case 'downloading':
      return state.fraction === null
        ? { mark: pillSpinner, ...plain(t('updateButtonDownloading')) }
        : {
            mark: {
              id: 'ring',
              node: (
                <span
                  className="ui-pill-ring"
                  style={{ '--pill-fraction': state.fraction } as CSSProperties}
                  aria-hidden="true"
                />
              )
            },
            ...plain(t('updateButtonProgress', { percent: Math.round(state.fraction * 100) }))
          };
    case 'installing':
      return {
        mark: pillSpinner,
        ...plain(t(state.waiting ? 'updateButtonWaiting' : 'updateButtonInstalling'))
      };
    case 'ready':
      return {
        tone: 'action',
        ...(state.how === 'native'
          ? {
              mark: { id: 'restart', node: <RotateCw {...ICON} /> },
              ...plain(t('updateButtonRestart'), t('updateHintRestart'))
            }
          : {
              mark: { id: 'install', node: <PackageOpen {...ICON} /> },
              ...plain(t('updateButtonInstall'), t('updateHintInstall', { version }).trim())
            })
      };
    case 'failed':
      return {
        tone: 'attention',
        mark: { id: 'failed', node: <AlertTriangle {...ICON} /> },
        ...plain(t('updateButtonFailed'))
      };
    case 'offline':
      return {
        mark: { id: 'offline', node: <PowerOff {...ICON} /> },
        ...plain(t('updateButtonOffline'))
      };
  }
}
