/**
 * One account in the table, in whichever of its two states it is in.
 *
 * Reading it: a name and its live code, which is also the button that copies
 * it. Being renamed: the name's field and a confirm/cancel pair, where the row
 * already is. The key itself is not edited: no new ones are taken here.
 *
 * The actions sit in the row rather than behind an overflow button, and they are
 * quiet rather than absent: borderless and muted at rest, full contrast when the
 * pointer is on the row. Hiding them cost a click on everything that is not
 * copying a code, and a "…" tells a newcomer nothing about what is inside it.
 *
 * The key, when shown, appears beside the code and copies the same way the code
 * does. Both of a row's copyable values then live in one place under one
 * gesture, instead of the key hanging under the name where nothing acts on it.
 */

import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { Check, Copy, Eye, EyeOff, KeyRound, Pencil, Trash2, X } from 'lucide-react';
import { Modal } from '../components/Modal';
import { Button, Checkbox, IconButton, Input } from '../components/ui/index';
import { ICON_SIZE, ICON_STROKE } from '../components/icons';
import { useToasts } from '../components/toast';
import { useI18n, type TranslationKey } from '../i18n';
import type { TwoFactorEntry, TwoFactorErrorCode } from '../api/two-factor';
import { copyText } from './clipboard';
import { CodeCell } from './CodeCell';
import type { TotpStep } from './totp-clock';

function apiErrorKey(code: TwoFactorErrorCode): TranslationKey {
  if (code === 'INVALID_NAME') return 'twoFactorNameRequired';
  return 'twoFactorSaveFailed';
}

// ---------------------------------------------------------------------------
// Reading a row
// ---------------------------------------------------------------------------

export function TwoFactorRow({
  entry,
  step,
  selected,
  onSelectedChange,
  onEdit,
  onDelete
}: {
  entry: TwoFactorEntry;
  step: TotpStep;
  selected: boolean;
  onSelectedChange: (selected: boolean) => void;
  onEdit: () => void;
  onDelete: () => Promise<TwoFactorErrorCode | null>;
}) {
  const { t } = useI18n();
  const { push } = useToasts();
  const titleId = useId();
  const [revealed, setRevealed] = useState(false);
  const [seedCopied, setSeedCopied] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [removing, setRemoving] = useState(false);

  useEffect(() => {
    if (!seedCopied) return;
    const timer = window.setTimeout(() => setSeedCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [seedCopied]);

  /**
   * The confirmation lands where the press did: a mark on the key itself when it
   * is on screen and was clicked, a toast when the press was the icon in the
   * actions and there is nothing on the row to mark.
   */
  const copySeed = (inline: boolean) => {
    void copyText(entry.seed).then(ok => {
      if (ok) {
        if (inline) setSeedCopied(true);
        else push({ tone: 'success', text: t('twoFactorCopied') });
        return;
      }
      // A failed copy must never look like a success: show the value instead so
      // it can still be selected by hand.
      setRevealed(true);
      push({ tone: 'error', text: t('twoFactorCopyFailed') });
    });
  };

  const confirmRemoval = async () => {
    setRemoving(true);
    const failure = await onDelete();
    setRemoving(false);
    setConfirming(false);
    if (failure) push({ tone: 'error', text: t('twoFactorDeleteFailed') });
  };

  return (
    <tr className={selected ? 'tfa-row is-selected' : 'tfa-row'}>
      <td className="tfa-cell-check">
        <Checkbox
          size="sm"
          className="tfa-check"
          checked={selected}
          aria-label={t('twoFactorSelectRow', { name: entry.name })}
          onChange={checked => onSelectedChange(checked)}
        />
      </td>

      <td className="tfa-cell-name">
        <span className="tfa-name" title={entry.name}>
          {entry.name}
        </span>
      </td>

      <td className="tfa-cell-code">
        {/* The flex lives on this wrapper, never on the cell: a `td` set to
            `display: flex` leaves the table layout, which cost the edit row's
            key field most of its width and broke the selected row's outline. */}
        <div className="tfa-code-cell">
          {revealed && (
            <Button
              color="neutral"
              variant="ghost"
              size="sm"
              className={seedCopied ? 'tfa-seed is-copied' : 'tfa-seed'}
              aria-label={t('twoFactorCopyKey')}
              onClick={() => copySeed(true)}
            >
              {/* The same mark the code carries, in the same place: two
                  copyable values on one row should not be copied by two
                  different-looking gestures. */}
              <span className="tfa-code-mark" aria-hidden="true">
                {seedCopied ? (
                  <Check size={14} strokeWidth={ICON_STROKE} />
                ) : (
                  <Copy size={14} strokeWidth={ICON_STROKE} />
                )}
              </span>
              <span className="tfa-seed-text">{entry.seed}</span>
            </Button>
          )}
          <CodeCell
            seed={entry.seed}
            step={step}
            label={entry.name}
            onCopyFailed={() => push({ tone: 'error', text: t('twoFactorCopyFailed') })}
          />
        </div>
      </td>

      <td className="tfa-cell-actions">
        <div className="tfa-actions">
          {/* Copying the key without putting it on screen stays its own action:
              handing a key to a colleague mid-screen-share should not flash it
              at the call. */}
          <IconButton label={t('twoFactorCopyKey')} onClick={() => copySeed(false)}>
            <KeyRound size={18} strokeWidth={ICON_STROKE} aria-hidden="true" />
          </IconButton>
          <IconButton
            label={revealed ? t('twoFactorHide') : t('twoFactorReveal')}
            aria-pressed={revealed}
            onClick={() => setRevealed(current => !current)}
          >
            {revealed ? (
              <EyeOff size={18} strokeWidth={ICON_STROKE} aria-hidden="true" />
            ) : (
              <Eye size={18} strokeWidth={ICON_STROKE} aria-hidden="true" />
            )}
          </IconButton>
          <IconButton label={t('twoFactorEdit')} onClick={onEdit}>
            <Pencil size={18} strokeWidth={ICON_STROKE} aria-hidden="true" />
          </IconButton>
          <IconButton
            label={t('twoFactorDelete')}
            className="tfa-danger"
            onClick={() => setConfirming(true)}
          >
            <Trash2 size={18} strokeWidth={ICON_STROKE} aria-hidden="true" />
          </IconButton>
        </div>

        {confirming && (
          <Modal labelledBy={titleId} onClose={() => setConfirming(false)} size="sm">
            <h3 id={titleId}>{t('twoFactorDeleteTitle')}</h3>
            {/* Said plainly, because it is true and there is no undo: the vault
                secret goes with the row. */}
            <p>{t('twoFactorDeleteBody', { name: entry.name })}</p>
            <div className="tfa-modal-actions">
              <Button type="button" variant="secondary" onClick={() => setConfirming(false)}>
                {t('twoFactorCancel')}
              </Button>
              <Button type="button" variant="danger" loading={removing} onClick={confirmRemoval}>
                {t('twoFactorDeleteConfirm')}
              </Button>
            </div>
          </Modal>
        )}
      </td>
    </tr>
  );
}

// ---------------------------------------------------------------------------
// Renaming a row
// ---------------------------------------------------------------------------

export function TwoFactorEditRow({
  initialName,
  onSave,
  onCancel
}: {
  initialName: string;
  onSave: (name: string) => Promise<TwoFactorErrorCode | null>;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState(initialName);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [saving, setSaving] = useState(false);
  const nameField = useRef<HTMLInputElement>(null);

  useEffect(() => {
    nameField.current?.focus();
  }, []);

  const submit = async () => {
    const cleanName = name.trim();
    if (cleanName === '') {
      setError('twoFactorNameRequired');
      return;
    }

    setSaving(true);
    const failure = await onSave(cleanName);
    setSaving(false);
    if (failure) setError(apiErrorKey(failure));
  };

  const onKeyDown = (event: { key: string; preventDefault: () => void }) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void submit();
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      onCancel();
    }
  };

  return (
    <tr className="tfa-row is-editing">
      <td className="tfa-cell-check" />
      <td colSpan={2}>
        <div className="tfa-edit-fields">
          <div className="tfa-edit-field">
            <ClearableField
              inputRef={nameField}
              value={name}
              label={t('twoFactorNamePlaceholder')}
              onChange={next => {
                setName(next);
                setError(null);
              }}
              onKeyDown={onKeyDown}
              focused
            />
            {error !== null && (
              <span className="tfa-edit-error" role="alert">
                {t(error)}
              </span>
            )}
          </div>
        </div>
      </td>
      <td className="tfa-cell-actions">
        <div className="tfa-actions">
          <IconButton
            label={t('twoFactorSave')}
            className="tfa-confirm"
            disabled={saving}
            onClick={() => void submit()}
          >
            <Check size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
          </IconButton>
          <IconButton label={t('twoFactorCancel')} className="tfa-reject" onClick={onCancel}>
            <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
          </IconButton>
        </div>
      </td>
    </tr>
  );
}

function ClearableField({
  value,
  label,
  onChange,
  onKeyDown,
  inputRef,
  focused = false
}: {
  value: string;
  label: string;
  onChange: (value: string) => void;
  onKeyDown: (event: { key: string; preventDefault: () => void }) => void;
  inputRef?: RefObject<HTMLInputElement | null>;
  focused?: boolean;
}) {
  const { t } = useI18n();
  return (
    <Input
      ref={inputRef}
      size="lg"
      className={focused ? 'tfa-field is-focus' : 'tfa-field'}
      type="text"
      value={value}
      spellCheck={false}
      autoComplete="off"
      aria-label={label}
      placeholder={label}
      onChange={event => onChange(event.target.value)}
      onKeyDown={onKeyDown}
      trailing={
        value !== '' && (
          <IconButton size="xs" label={t('twoFactorClearField')} onClick={() => onChange('')}>
            <X size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />
          </IconButton>
        )
      }
    />
  );
}
