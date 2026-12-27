import { useLaunchCopyMark } from './LaunchCopyHistory';
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Check, Copy, ExternalLink, Pencil } from 'lucide-react';
import { Button, Collapse, Input, Textarea } from '../../components/ui/index';
import { ICON } from '../../components/icons';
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
  campaignOrdinal,
  campaignBudget,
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
  campaignOrdinal?: string;
  campaignBudget?: string;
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
  const inlineEdit = !campaignOrdinal;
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
     turned off to the page: the one that had it has it back, unless the person went elsewhere.
     Chromium drops it while the attribute is being written, before any effect can look, so the
     control is remembered when it takes the focus and forgotten only when it gives it up itself. */
  const focused = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (disabled) return;
    const back = focused.current;
    const active = document.activeElement;
    if (!back || back === active) return;
    if (back.isConnected && (!active || active === document.body))
      back.focus({ preventScroll: true });
    else focused.current = null;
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
  const editButton = editable && (
    <Button
      variant="ghost"
      size="sm"
      className="launch-result-edit"
      disabled={disabled}
      aria-label={editing ? t('launchesDone') : t('launchesEditField', { field: label })}
      onClick={() => setEditing(v => !v)}
    >
      {editing ? <Check {...ICON} /> : <Pencil {...ICON} />}
    </Button>
  );
  return (
    <div
      onFocus={event => {
        focused.current = event.target;
      }}
      onBlur={event => {
        // Another window in front blurs it too, and the document still holds it as its own.
        if (!event.target.matches(':disabled') && document.activeElement !== event.target)
          focused.current = null;
      }}
      className={`${alreadyCopied ? 'launch-result-already-copied ' : ''}launch-result-row${campaignOrdinal ? ' launch-result-campaign-row' : ''} ${copied ? 'launch-result-copied' : changed ? 'launch-result-changed' : ''}`}
    >
      <div className="flex items-center justify-between gap-2">
        {!campaignOrdinal && <span className="min-w-0 font-medium">{displayLabel ?? label}</span>}
        <div className="flex shrink-0 items-center gap-1">
          {action}
          {!inlineEdit && editButton}
        </div>
      </div>
      <div
        className={`launch-result-value-actions${inlineEdit ? ' launch-result-inline-actions' : ''}`}
      >
        {editing ? (
          <Input
            className="launch-result-editor"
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
        ) : (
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
              {alreadyCopied || copied ? <Check {...ICON} /> : <Copy {...ICON} />}
              <span>{t(alreadyCopied || copied ? 'launchesCopied' : 'launchesCopyValue')}</span>
            </span>
          </Button>
        )}
        {inlineEdit && editButton}
        {(inlineEdit || !editing) && openExternal && !invalid && (
          <a
            className="launch-result-external"
            href={value}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t('launchesOpenLink')}
            onClick={event => event.stopPropagation()}
          >
            <ExternalLink {...ICON} />
          </a>
        )}
      </div>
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
