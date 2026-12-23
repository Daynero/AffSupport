import { memo, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Input, Popover } from '../components/ui/index';
import type { Language } from '../i18n';
import { languageDisplayName } from './language';

/**
 * One searchable language picker for every place a target language is chosen.
 *
 * The list is fifty-odd entries, which is past what a native `<select>` can be scanned by
 * eye; typing three letters is faster than scrolling, and the same control in the row and
 * in the viewer means a person learns it once.
 */
function optionIdFor(listId: string, code: string): string {
  return `${listId}-${code.replace(/[^A-Za-z0-9]/gu, '-')}`;
}

export const LanguageCombobox = memo(function LanguageCombobox({
  value,
  codes,
  language,
  label,
  compact = false,
  disabled = false,
  /** What the code `auto` is called, for a picker that offers automatic detection. */
  autoLabel,
  /**
   * Codes to keep at the top of the list, in this order.
   *
   * Used where the likely answers are known in advance — the languages Whisper mistakes
   * for the one it named — so correcting a misdetection is a glance rather than a search
   * through a hundred names.
   */
  pinned,
  emptyLabel,
  ariaLabelledBy,
  hint,
  onChange
}: {
  value: string;
  codes: readonly string[];
  language: Language;
  label: string;
  /** Inline in a row: sized to its text, styled as a quiet control rather than a field. */
  compact?: boolean;
  disabled?: boolean;
  autoLabel?: string;
  pinned?: readonly string[];
  /** Shown when the search matches nothing. */
  emptyLabel?: string;
  /** The visible label's id, when there is one; the accessible name then follows it. */
  ariaLabelledBy?: string;
  /** What the setting does, read out after its name. */
  hint?: string;
  /**
   * Kept for the callers that pass it. The list is always on the body now —
   * anchoring is what sends it there, and a list card clips anything that is
   * not.
   */
  portal?: boolean;
  onChange: (code: string) => void;
}) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const field = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);

  /*
   * What has been typed, or `null` for "nothing typed — show the chosen language".
   *
   * An empty string is a real state and a different one: it is the field cleared to type a
   * search into. Conflating the two meant deleting the last character redrew the language's
   * name, so the field could not be emptied at all.
   */
  const [query, setQuery] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const name = (code: string) =>
    code === 'auto' && autoLabel ? autoLabel : languageDisplayName(code, language);
  const options = useMemo(() => {
    const top = (pinned ?? []).filter(code => code !== 'auto' && codes.includes(code));
    const promoted = new Set(top);
    const named = codes
      .filter(code => code !== 'auto' && !promoted.has(code))
      .map(code => ({ code, name: languageDisplayName(code, language), pinned: false }))
      .sort((left, right) => left.name.localeCompare(right.name, language));
    // Automatic detection, when offered, stays first rather than sorting into the A's, and
    // the pinned answers follow it in the order they were given.
    return [
      ...(codes.includes('auto') && autoLabel
        ? [{ code: 'auto', name: autoLabel, pinned: false }]
        : []),
      ...top.map(code => ({ code, name: languageDisplayName(code, language), pinned: true })),
      ...named
    ];
  }, [codes, language, autoLabel, pinned]);
  const filtered = useMemo(() => {
    const needle = (query ?? '').trim().toLocaleLowerCase(language);
    return needle
      ? options.filter(item => item.name.toLocaleLowerCase(language).includes(needle))
      : options;
  }, [options, language, query]);

  // While the person has typed nothing the highlight sits on the current choice; it used to
  // sit on the first name alphabetically, so Enter on a freshly opened list quietly switched
  // a Ukrainian target to Arabic.
  useEffect(() => {
    if (query) {
      setActiveIndex(0);
      return;
    }
    const current = filtered.findIndex(item => item.code === value);
    setActiveIndex(current < 0 ? 0 : current);
  }, [query, filtered, value, open]);
  // The keyboard's choice stays in view; arrowing past the bottom of the list used to move
  // the highlight out of sight. Only the list scrolls: `scrollIntoView` also moved the page,
  // and on a phone it threw the field itself under the pinned intake zone (070 phase 9г).
  useEffect(() => {
    if (!open) return;
    const item = document.getElementById(listId)?.querySelector<HTMLElement>('li.is-active');
    const box = item?.closest<HTMLElement>('.transcript-language-listbox');
    if (!item || !box) return;
    const shown = box.getBoundingClientRect();
    const row = item.getBoundingClientRect();
    if (row.top < shown.top) box.scrollTop -= shown.top - row.top;
    else if (row.bottom > shown.bottom) box.scrollTop += row.bottom - shown.bottom;
  }, [open, activeIndex, listId]);

  const choose = (code: string) => {
    onChange(code);
    setOpen(false);
    setQuery(null);
  };
  const optionId = (code: string) => optionIdFor(listId, code);
  // What the field reads right now: what is being typed, or the language that is chosen.
  const shown = open && query !== null ? query : name(value);

  return (
    <div
      ref={field}
      className={`transcript-language-combobox${compact ? ' is-compact' : ''}`}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setOpen(false);
          setQuery(null);
        }
      }}
    >
      {/* The inventory's field around the one combobox the product writes by hand (070 T035):
          `SelectMenu` is React Aria's combobox, which opens on typing rather than on focus,
          selects nothing on focus, has no chip-sized inline form and no pinned group above
          the alphabet — the four things this picker is for. */}
      <Input
        size={compact ? 'xs' : 'md'}
        role="combobox"
        aria-label={ariaLabelledBy ? undefined : label}
        aria-labelledby={ariaLabelledBy}
        aria-describedby={hint ? `${listId}-hint` : undefined}
        aria-autocomplete="list"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={
          open && filtered[activeIndex] ? optionId(filtered[activeIndex].code) : undefined
        }
        disabled={disabled}
        // Lets a chip-sized picker hug the name it shows: about one character per letter,
        // as the input's own `size` attribute measured it.
        style={compact ? { width: `${Math.max(6, shown.length + 1)}ch` } : undefined}
        value={shown}
        onFocus={event => {
          setOpen(true);
          setQuery(null);
          // Selected, so the first keystroke replaces the name rather than appending to it.
          event.currentTarget.select();
        }}
        onClick={() => setOpen(true)}
        onChange={event => {
          setOpen(true);
          setQuery(event.target.value);
        }}
        onKeyDown={event => {
          if (event.key === 'ArrowDown') {
            event.preventDefault();
            setOpen(true);
            setActiveIndex(index => (filtered.length ? (index + 1) % filtered.length : 0));
          } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            setActiveIndex(index =>
              filtered.length ? (index - 1 + filtered.length) % filtered.length : 0
            );
          } else if (event.key === 'Enter' && open && filtered[activeIndex]) {
            event.preventDefault();
            choose(filtered[activeIndex].code);
          } else if (event.key === 'Escape' && open) {
            event.stopPropagation();
            setOpen(false);
            setQuery(null);
          }
        }}
      />
      {hint && (
        <span id={`${listId}-hint`} hidden>
          {hint}
        </span>
      )}
      {/*
       * One list, in one of two homes. Inside a list card the card clips what
       * spills past its edge, so there the surface is anchored — and anchoring
       * is what sends it to the body. Elsewhere it stays where it is written.
       */}
      <Popover
        open={open}
        onClose={() => {
          setOpen(false);
          setQuery(null);
        }}
        /* Always anchored, which is what portals it. The list used to have a
           second, in-place home for the viewer, where a `position: absolute`
           list sat above the dialog's chrome; on the body it is above it
           anyway, and one home is one set of rules. */
        anchor={field}
        placement="bottom-start"
        frequent
        matchWidth
        /* A chip-sized field still needs a list wide enough to read a language
           name in. */
        minWidth={220}
        maxHeight={240}
        label={label}
        surface="none"
        className="transcript-language-listbox"
      >
        <ul id={listId} ref={list} role="listbox">
          {filtered.length ? (
            filtered.map((item, index) => (
              <li
                id={optionId(item.code)}
                key={item.code}
                role="option"
                aria-selected={item.code === value}
                className={`${index === activeIndex ? 'is-active' : ''}${
                  item.pinned ? ' is-pinned' : ''
                }`.trim()}
                onPointerDown={event => event.preventDefault()}
                onClick={() => choose(item.code)}
              >
                {item.name}
              </li>
            ))
          ) : (
            <li className="is-empty">{emptyLabel ?? label}</li>
          )}
        </ul>
      </Popover>
    </div>
  );
});
