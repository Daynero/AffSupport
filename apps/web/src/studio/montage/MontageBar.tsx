/**
 * The editor's top bar (087): back, the montage's name, the variations, and the two things
 * that are always at hand, the balance and the export.
 */

import { ArrowLeft } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { Button, Input, SegmentedControl } from '../../components/ui/index';
import { CreditsButton } from '../../credits/CreditsButton';
import { useI18n } from '../../i18n';
import { leaveCopy } from '../../lib/auto-crossfade';
import { BeforeChange } from '../../lib/before-change';
import { moveFromPlaces, rememberPlaces } from '../../lib/layout-move';
import { holdEdge, moveEdgeFrom, seenWidth } from './frame-move';

/** More than this many variations are told by their numbers alone: the words would not fit. */
const NAMED_VARIATIONS = 4;

/** The tabs with the frame drawn behind them: the frame's end travels, which a border cannot. */
const TABS = '.montage-bar-tabs:not([data-auto-ghost])';
const TAB = '.ui-segmented > button:not([data-auto-ghost])';

export interface MontageBarProps {
  name: string;
  onRename(name: string): void;
  onBack(): void;
  variations: number;
  index: number;
  onVariation(index: number): void;
  /** A save that failed; nothing is shown otherwise. */
  unsaved: boolean;
  onSave(): void;
  exportSlot: ReactNode;
  /** The montage's name as an element: what a tool's guide pin stands beside (094). */
  nameRef?: (element: HTMLElement | null) => void;
}

export function MontageBar({
  name,
  onRename,
  onBack,
  variations,
  index,
  onVariation,
  unsaved,
  onSave,
  exportSlot,
  nameRef
}: MontageBarProps) {
  const { t } = useI18n();
  const slot = useRef<HTMLDivElement>(null);
  const named = variations <= NAMED_VARIATIONS;
  // A variation that goes fades where it stood, and the rest travel to close the gap or open one.
  const wide = useRef(0);
  const frameOf = () => slot.current?.querySelector<HTMLElement>(`${TABS} > .montage-bar-frame`);
  const makeWay = () => {
    wide.current = 0;
    const tabs = slot.current?.querySelector<HTMLElement>(TABS);
    if (!tabs) return;
    const each = [...tabs.querySelectorAll<HTMLElement>(TAB)];
    // The last pair goes whole, and so do words that give way to numbers.
    if (variations < 2 || named !== each.length <= NAMED_VARIATIONS) {
      holdEdge(frameOf());
      return leaveCopy(tabs, 'is-leaving');
    }
    wide.current = seenWidth(frameOf());
    rememberPlaces(slot.current, `${TABS}, ${TABS} ${TAB}`);
    for (const tab of each.slice(variations)) leaveCopy(tab, 'is-leaving');
  };
  useLayoutEffect(() => {
    moveFromPlaces(slot.current);
    moveEdgeFrom(frameOf(), wide.current);
  }, [variations]);
  return (
    <header className="montage-bar">
      <BeforeChange of={variations} run={makeWay} />
      <div className="montage-bar-side">
        <Button
          size="sm"
          variant="ghost"
          color="neutral"
          className="montage-bar-back"
          aria-label={t('montageBack')}
          leading={<ArrowLeft size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
          onClick={onBack}
        >
          {t('studioShelfProjects')}
        </Button>
        <span ref={nameRef} className="montage-bar-name">
          <MontageName name={name} onRename={onRename} />
        </span>
      </div>
      <div ref={slot} className="montage-bar-variations">
        {variations > 1 && (
          <div key={named ? 'words' : 'numbers'} className="montage-bar-tabs">
            <span className="montage-bar-frame" aria-hidden="true" />
            <SegmentedControl
              size="sm"
              label={t('insertsVariations')}
              value={String(index)}
              onChange={value => onVariation(Number(value))}
              options={Array.from({ length: variations }, (_, at) => {
                const full = t('insertsVariationTab', { number: at + 1 });
                return { value: String(at), label: named ? full : String(at + 1), title: full };
              })}
            />
          </div>
        )}
      </div>
      <div className="montage-bar-side is-end">
        {unsaved && (
          <Button
            size="sm"
            variant="soft"
            color="error"
            className="montage-bar-unsaved"
            onClick={onSave}
          >
            {t('studioUnsaved')}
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
