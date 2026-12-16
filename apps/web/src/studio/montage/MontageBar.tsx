/**
 * The editor's top bar (087): back, the montage's name, the variations, and the two things
 * that are always at hand, the balance and the export.
 */

import { ArrowLeft } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { Button, IconButton, Input, SegmentedControl } from '../../components/ui/index';
import { CreditsButton } from '../../credits/CreditsButton';
import { useI18n } from '../../i18n';

/** More than this many variations are told by their numbers alone: the words would not fit. */
const NAMED_VARIATIONS = 4;

export interface MontageBarProps {
  name: string;
  onRename(name: string): void;
  onBack(): void;
  variations: number;
  index: number;
  onVariation(index: number): void;
  /** A save that failed, or a change made in another tab; nothing is shown otherwise. */
  trouble: 'failed' | 'stale' | null;
  onTrouble(): void;
  exportSlot: ReactNode;
}

export function MontageBar({
  name,
  onRename,
  onBack,
  variations,
  index,
  onVariation,
  trouble,
  onTrouble,
  exportSlot
}: MontageBarProps) {
  const { t } = useI18n();
  return (
    <header className="montage-bar">
      <div className="montage-bar-side">
        <IconButton label={t('montageBack')} onClick={onBack}>
          <ArrowLeft size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </IconButton>
        <MontageName name={name} onRename={onRename} />
      </div>
      {variations > 1 ? (
        <SegmentedControl
          size="sm"
          label={t('insertsVariations')}
          value={String(index)}
          onChange={value => onVariation(Number(value))}
          options={Array.from({ length: variations }, (_, at) => {
            const full = t('insertsVariationTab', { number: at + 1 });
            return {
              value: String(at),
              label: variations > NAMED_VARIATIONS ? String(at + 1) : full,
              title: full
            };
          })}
        />
      ) : (
        <span />
      )}
      <div className="montage-bar-side is-end">
        {trouble && (
          <Button
            size="sm"
            variant="soft"
            color={trouble === 'failed' ? 'error' : 'warning'}
            onClick={onTrouble}
          >
            {t(trouble === 'failed' ? 'studioUnsaved' : 'studioStale')}
          </Button>
        )}
        <CreditsButton compact />
        {exportSlot}
      </div>
    </header>
  );
}

/** The name, and the one place it is changed: a press turns it into a field right where it is. */
function MontageName({ name, onRename }: { name: string; onRename(name: string): void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(name);
  const press = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const wasEditing = useRef(false);
  const live = useRef(false);
  // Set when the field ends by a key or a blur, so the name does not take focus back from
  // whatever the person pressed to leave it.
  const takeFocus = useRef(false);

  useEffect(() => {
    if (editing) {
      field.current?.focus();
      field.current?.select();
    } else if (wasEditing.current && takeFocus.current) press.current?.focus();
    wasEditing.current = editing;
  }, [editing]);

  const finish = (save: boolean, byKey: boolean) => {
    // A field that is removed may still report its blur: the first ending is the only one.
    if (!live.current) return;
    live.current = false;
    takeFocus.current = byKey;
    const next = draft.trim();
    if (save && next && next !== name) onRename(next);
    setEditing(false);
  };

  if (editing)
    return (
      <Input
        ref={field}
        size="sm"
        className="montage-name-field"
        aria-label={name}
        value={draft}
        maxLength={120}
        onChange={event => setDraft(event.target.value)}
        onBlur={() => finish(true, false)}
        onKeyDown={event => {
          if (event.key !== 'Enter' && event.key !== 'Escape') return;
          // Focus goes back to the name at once: the same press must not open it again.
          event.preventDefault();
          event.stopPropagation();
          finish(event.key === 'Enter', true);
        }}
      />
    );
  return (
    <Button
      ref={press}
      size="sm"
      variant="ghost"
      className="montage-name-button"
      title={name}
      onClick={() => {
        setDraft(name);
        live.current = true;
        setEditing(true);
      }}
    >
      <span className="montage-name">{name}</span>
    </Button>
  );
}
