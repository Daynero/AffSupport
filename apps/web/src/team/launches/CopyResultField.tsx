import { useLaunchCopyMark } from './LaunchCopyHistory';
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Check, Copy, ExternalLink, Pencil } from 'lucide-react';
import { Button, Collapse, Input, Textarea } from '../../components/ui/index';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { useI18n } from '../../i18n';
export function CopyResultField({
  copyKey,
  label,
  displayLabel,
  baseline,
  value,
  onChange,
  editable = false,
  disabled = false,
  compact = false,
  campaignOrdinal,
  campaignBudget,
  hideLabel = false,
  openExternal = false,
  validate,
  onCopyOutcome,
  action
}: {
  action?: ReactNode;
  copyKey?: string;
  label: string;
  displayLabel?: string;
  baseline: string;
  value: string;
  onChange?: (value: string) => void;
  editable?: boolean;
  disabled?: boolean;
  compact?: boolean;
  campaignOrdinal?: string;
  campaignBudget?: string;
  hideLabel?: boolean;
  openExternal?: boolean;
  validate?: (value: string) => boolean;
  onCopyOutcome?: (outcome: 'success' | 'failure') => void;
}) {
  const { t } = useI18n();
  const copiedDescriptionId = useId();
  const [editing, setEditing] = useState(false);
  const [flashValue, setFlashValue] = useState<string | null>(null);
  const [sessionCopiedValue, setSessionCopiedValue] = useState<string | null>(null);
  const copied = flashValue === value;
  const remembered = useLaunchCopyMark(copyKey, value);
  const alreadyCopied =
    (remembered.seen || (!remembered.managed && sessionCopiedValue === value)) && !copied;
  const [failed, setFailed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const editor = useRef<HTMLInputElement>(null);
  const copyButton = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  const changed = value !== baseline;
  // Kept once shown, so that restoring has a line to fold away.
  const everChanged = useRef(false);
  if (changed) everChanged.current = true;
  const mounted = useRef(false);
  const valueRef = useRef(value);
  valueRef.current = value;
  const restoring = useRef(false);
  const invalid =
    !value.length ||
    value.length > 8192 ||
    /\p{Cc}/u.test(value) ||
    (validate ? !validate(value) : false);
  const inlineEdit = compact && !campaignOrdinal;
  useEffect(() => {
    setFlashValue(null);
    setSessionCopiedValue(null);
    setFailed(false);
    if (!restoring.current) return;
    // The line folds away with the button in it, so the focus goes to the value: only now,
    // since a value that could not be copied had its own button off.
    restoring.current = false;
    (editor.current ?? copyButton.current)?.focus();
  }, [value]);
  useEffect(() => {
    if (editing) editor.current?.focus();
    else if (wasEditing.current) copyButton.current?.focus();
    wasEditing.current = editing;
  }, [editing]);
  /* A save turns the controls off for a moment, and the browser drops the focus of a control
     turned off to the page: the one that had it has it back, unless the person went elsewhere. */
  const root = useRef<HTMLDivElement>(null);
  const interrupted = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (disabled) {
      interrupted.current =
        active instanceof HTMLElement && root.current?.contains(active) ? active : null;
      return;
    }
    const back = interrupted.current;
    interrupted.current = null;
    if (back?.isConnected && (!active || active === document.body))
      back.focus({ preventScroll: true });
  }, [disabled]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);
  const copy = async (keyboardActivation: boolean) => {
    if (invalid || disabled) return;
    const selection = window.getSelection();
    if (
      !keyboardActivation &&
      selection &&
      !selection.isCollapsed &&
      (copyButton.current?.contains(selection.anchorNode) ||
        copyButton.current?.contains(selection.focusNode))
    )
      return;
    setFailed(false);
    const copiedValue = value;
    const remember = remembered.remember;
    try {
      await navigator.clipboard.writeText(copiedValue);
      const sameScope = remember();
      if (!sameScope || !mounted.current || valueRef.current !== copiedValue) return;
      try {
        onCopyOutcome?.('success');
      } catch {
        // Reporting failure cannot undo a successful clipboard write.
      }

      setFlashValue(copiedValue);
      setSessionCopiedValue(copiedValue);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setFlashValue(null), 1500);
    } catch {
      if (mounted.current && valueRef.current === copiedValue) {
        setFailed(true);
        try {
          onCopyOutcome?.('failure');
        } catch {
          // Keep the actual clipboard error visible.
        }
      }
    }
  };
  return (
    <div
      ref={root}
      className={`${alreadyCopied ? 'launch-result-already-copied ' : ''}${compact ? `launch-result-row${campaignOrdinal ? ' launch-result-campaign-row' : ''}${hideLabel ? ' launch-result-hide-label' : ''}` : 'flex min-w-0 flex-col gap-1 rounded-md border p-2'} ${compact ? (copied ? 'launch-result-copied' : changed ? 'launch-result-changed' : '') : copied ? 'border-success-border bg-success-soft' : changed ? 'border-warning-border bg-warning-soft' : 'border-neutral-border bg-surface'}`}
    >
      <div className="flex items-center justify-between gap-2">
        {!campaignOrdinal && <span className="min-w-0 font-medium">{displayLabel ?? label}</span>}
        <div className="flex shrink-0 items-center gap-1">
          {action}
          {editable && !inlineEdit && (
            <Button
              variant="ghost"
              size="sm"
              className={compact ? 'launch-result-edit' : undefined}
              disabled={disabled}
              aria-label={editing ? t('launchesDone') : t('launchesEditField', { field: label })}
              onClick={() => setEditing(v => !v)}
            >
              {compact ? (
                editing ? (
                  <Check size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                ) : (
                  <Pencil size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                )
              ) : editing ? (
                t('launchesDone')
              ) : (
                t('launchesEdit')
              )}
            </Button>
          )}
        </div>
      </div>
      {editing ? (
        <div
          className={`launch-result-value-actions${inlineEdit ? ' launch-result-inline-actions' : ''}`}
        >
          <Input
            className={compact ? 'launch-result-editor' : undefined}
            ref={editor}
            aria-label={label}
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            value={value}
            disabled={disabled}
            onChange={e => onChange?.(e.target.value)}
            onPaste={e => {
              if (disabled || !onChange) return;
              const text = e.clipboardData.getData('text');
              if (!text) return;
              e.preventDefault();
              const start = e.currentTarget.selectionStart ?? value.length;
              const end = e.currentTarget.selectionEnd ?? start;
              onChange(value.slice(0, start) + text + value.slice(end));
            }}
            onKeyDown={e => {
              if (e.key === 'Enter') setEditing(false);
            }}
          />
          {inlineEdit && editable && (
            <Button
              variant="ghost"
              size="sm"
              className="launch-result-edit"
              disabled={disabled}
              aria-label={t('launchesDone')}
              onClick={() => setEditing(false)}
            >
              <Check size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            </Button>
          )}
          {inlineEdit && openExternal && !invalid && (
            <a
              className="launch-result-external"
              href={value}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={t('launchesOpenLink')}
              onClick={event => event.stopPropagation()}
            >
              <ExternalLink size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            </a>
          )}
        </div>
      ) : (
        <div
          className={`launch-result-value-actions${inlineEdit ? ' launch-result-inline-actions' : ''}`}
        >
          <Button
            ref={copyButton}
            variant="ghost"
            color="neutral"
            className="launch-result-value w-full justify-start text-left"
            aria-label={t('launchesCopyField', { field: label })}
            aria-describedby={alreadyCopied ? copiedDescriptionId : undefined}
            disabled={disabled || invalid}
            onClick={event => void copy(event.detail === 0)}
          >
            {campaignOrdinal && (
              <span className="launch-result-campaign-ordinal">{campaignOrdinal}</span>
            )}
            {campaignBudget && (
              <span className="launch-result-campaign-budget">{campaignBudget}</span>
            )}
            <span className="launch-result-text text-left">{value}</span>
            <span className="launch-copy-affordance">
              {alreadyCopied || copied ? (
                <Check size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
              ) : (
                <Copy size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
              )}
              <span>{t(alreadyCopied || copied ? 'launchesCopied' : 'launchesCopyValue')}</span>
            </span>
          </Button>
          {inlineEdit && editable && (
            <Button
              variant="ghost"
              size="sm"
              className="launch-result-edit"
              disabled={disabled}
              aria-label={editing ? t('launchesDone') : t('launchesEditField', { field: label })}
              onClick={() => setEditing(v => !v)}
            >
              {editing ? (
                <Check size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
              ) : (
                <Pencil size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
              )}
            </Button>
          )}
          {openExternal && !invalid && (
            <a
              className="launch-result-external"
              href={value}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={t('launchesOpenLink')}
              onClick={event => event.stopPropagation()}
            >
              <ExternalLink size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            </a>
          )}
        </div>
      )}
      {invalid && (
        <p role="alert" className="text-error-text">
          {t('launchesInvalid')}
        </p>
      )}
      {alreadyCopied && (
        <span id={copiedDescriptionId} className="visually-hidden">
          {t('launchesAlreadyCopied')}
        </span>
      )}
      {copied && (
        <span role="status" className="visually-hidden">
          {t('launchesCopied')}
        </span>
      )}
      {failed && (
        <div>
          <p role="alert" className="text-error-text">
            {t('launchesCopyFailed')}
          </p>
          <Textarea
            aria-label={label}
            value={value}
            readOnly
            onFocus={e => e.currentTarget.select()}
          />
        </div>
      )}
      {/* A line of its own: beside the value these words were drawn over its copy icon. */}
      {(editable || changed) && (
        <Collapse open={changed} className="launch-result-manual-fold">
          {everChanged.current && (
            <div className="launch-result-manual">
              <span className="text-label text-warning-text">{t('launchesManual')}</span>
              {editable && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={disabled}
                  onClick={() => {
                    restoring.current = true;
                    onChange?.(baseline);
                  }}
                >
                  {t('launchesReset')}
                </Button>
              )}
            </div>
          )}
        </Collapse>
      )}
    </div>
  );
}
