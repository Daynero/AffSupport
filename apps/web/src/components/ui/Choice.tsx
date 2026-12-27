import { Checkbox as HeroCheckbox } from '@heroui/react/checkbox';
import { Slider as HeroSlider } from '@heroui/react/slider';
import { Switch as HeroSwitch } from '@heroui/react/switch';
import { ToggleButton } from '@heroui/react/toggle-button';
import { ToggleButtonGroup } from '@heroui/react/toggle-button-group';
import { useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { FOCUS_HINT } from '../../lib/overlayTips';
import { heroSize, uiClasses, useNativeAttributes, type UiSize } from './types';

/**
 * Choice controls (021 T019, rebuilt on HeroUI in 024).
 *
 * Checkbox, Switch, Slider, SegmentedControl and RadioGroup — including the
 * picto variant, which is this product's own and is specified in
 * `docs/DESIGN.md` down to the pixel: 44×38 plates, `is-selected` (never
 * `is-active`, which does not exist in this system), `is-labeled` for short
 * values like `24` or `1080p`, and `is-single` for a lone toggle, where the
 * container's border disappears so there is not a double outline.
 *
 * ## What the library brought
 *
 * Two of these were a row of `<button role="radio">` with no arrow keys. A
 * radio group that cannot be driven by the arrow keys is a radio group in
 * appearance only, and the picto group — this product's signature control, on
 * the compressor's main screen — was one of them. Both are `ToggleButtonGroup`
 * now, which is the same markup with the keyboard included.
 *
 * `indeterminate` stops being a poke into the DOM through a ref and becomes
 * what it always was: a piece of state the control is told about.
 *
 * ## What the product kept
 *
 * The classes, and therefore the appearance. `components.css` still draws every
 * one of these, from the `soty` layer above the library.
 */

export interface CheckboxProps {
  label?: ReactNode;
  size?: Extract<UiSize, 'xs' | 'sm' | 'md'>;
  checked?: boolean;
  defaultChecked?: boolean;
  indeterminate?: boolean;
  disabled?: boolean;
  /**
   * Told whether it is now checked — not handed a DOM event to read it from.
   *
   * The second argument carries the one thing a caller legitimately read off
   * that event: whether Shift was down, which is how a list does range
   * selection. React Aria's own `onChange` gives the value and nothing else, so
   * the modifier is captured on the way in rather than lost.
   */
  onChange?: (checked: boolean, modifiers: { shiftKey: boolean }) => void;
  className?: string;
  name?: string;
  value?: string;
  id?: string;
  autoFocus?: boolean;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
}

export function Checkbox({
  label,
  size = 'md',
  checked,
  defaultChecked,
  indeterminate = false,
  disabled,
  onChange,
  className,
  ...props
}: CheckboxProps) {
  // Range selection is a shift-click, so the pointer is the only place the
  // modifier has to be caught.
  const shiftKey = useRef(false);
  return (
    <HeroCheckbox
      {...props}
      isSelected={checked}
      defaultSelected={defaultChecked}
      isIndeterminate={indeterminate}
      isDisabled={disabled}
      onMouseDownCapture={event => {
        shiftKey.current = event.shiftKey;
      }}
      onChange={next => onChange?.(next, { shiftKey: shiftKey.current })}
      className={uiClasses('checkbox', { size, states: { disabled }, className })}
    >
      {/*
       * `Content` is the control, not the caption.
       *
       * HeroUI's checkbox root is a *field* — a wrapper — and `Content` is the
       * button inside it that takes the press and carries the `checkbox` role.
       * Rendering it only when there was a visible label left every unlabelled
       * checkbox in the product as a plain `<div>`: no role, no focus, no
       * name, nothing for a keyboard or a screen reader to find. It looked
       * right and could not be used (024).
       *
       * The accessible name goes here for the same reason: on the field it
       * names a wrapper nobody can reach.
       */}
      <HeroCheckbox.Content
        className="ui-checkbox-content"
        aria-label={props['aria-label']}
        aria-labelledby={props['aria-labelledby']}
        aria-describedby={props['aria-describedby']}
      >
        <HeroCheckbox.Control className="ui-checkbox-mark">
          <HeroCheckbox.Indicator />
        </HeroCheckbox.Control>
        {label && <span className="ui-checkbox-label">{label}</span>}
      </HeroCheckbox.Content>
    </HeroCheckbox>
  );
}

export interface SwitchProps {
  label?: ReactNode;
  size?: Extract<UiSize, 'sm' | 'md'>;
  checked?: boolean;
  defaultChecked?: boolean;
  disabled?: boolean;
  onChange?: (checked: boolean) => void;
  className?: string;
  name?: string;
  id?: string;
  /** What the setting does: shown to a keyboard on focus, read out after the name. */
  hint?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
}

export function Switch({
  label,
  size = 'md',
  checked,
  defaultChecked,
  disabled,
  onChange,
  className,
  hint,
  ...props
}: SwitchProps) {
  const hintId = useId();
  return (
    <HeroSwitch
      {...props}
      {...(hint && { 'aria-describedby': hintId, [FOCUS_HINT]: hint })}
      isSelected={checked}
      defaultSelected={defaultChecked}
      isDisabled={disabled}
      onChange={onChange}
      className={uiClasses('switch', { size, states: { disabled }, className })}
    >
      <HeroSwitch.Content className="ui-switch-label">
        <HeroSwitch.Control className="ui-switch-track">
          <HeroSwitch.Thumb className="ui-switch-thumb" />
        </HeroSwitch.Control>
        {label}
        {hint && (
          <span id={hintId} hidden>
            {hint}
          </span>
        )}
      </HeroSwitch.Content>
    </HeroSwitch>
  );
}

/**
 * A toggle button that keeps its tooltip.
 *
 * React Aria filters `title` off the DOM props it forwards, and in a picto
 * group the tooltip is not decoration — it is the only place the option's name
 * is written (docs/DESIGN.md: the plate carries an icon, the words live in the
 * tip). So it goes on the node.
 */
function TitledToggleButton({
  title,
  children,
  ...props
}: Omit<Parameters<typeof ToggleButton>[0], 'title'> & { title?: string }) {
  const ref = useRef<HTMLButtonElement>(null);
  useNativeAttributes(ref, { title });
  return (
    <ToggleButton {...props} ref={ref}>
      {children}
    </ToggleButton>
  );
}

export interface SegmentedControlProps<T extends string> {
  /** null: which one holds is not known yet, so none is shown as chosen. */
  value: T | null;
  options: ReadonlyArray<{
    value: T;
    label: ReactNode;
    title?: string;
    /** One option that cannot be taken right now; `title` should say why. */
    disabled?: boolean;
  }>;
  onChange: (value: T) => void;
  /** Names the group for assistive technology. */
  label: string;
  size?: Extract<UiSize, 'xs' | 'sm' | 'md'>;
  disabled?: boolean;
  className?: string;
}

export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  label,
  size = 'md',
  disabled = false,
  className
}: SegmentedControlProps<T>) {
  return (
    <ToggleButtonGroup
      selectionMode="single"
      disallowEmptySelection
      selectedKeys={value === null ? [] : [value]}
      onSelectionChange={keys => {
        const [first] = [...keys];
        if (first !== undefined) onChange(String(first) as T);
      }}
      isDisabled={disabled}
      size={heroSize(size)}
      aria-label={label}
      className={uiClasses('segmented', { size, states: { disabled }, className })}
    >
      {options.map(option => (
        <TitledToggleButton
          key={option.value}
          id={option.value}
          title={option.title}
          /* An option drawn as an icon is named by its title (070): a tooltip alone is the
             accessible name of last resort, and some readers skip it. */
          aria-label={typeof option.label === 'string' ? undefined : option.title}
          isDisabled={option.disabled}
          className={option.value === value ? 'is-selected' : undefined}
        >
          {option.label}
        </TitledToggleButton>
      ))}
    </ToggleButtonGroup>
  );
}

/** Voice control finds a button by the word on it, so that word has to be in its name. */
function spokenName(label: string, word?: string): string {
  return !word || label.toLocaleLowerCase().includes(word.toLocaleLowerCase())
    ? label
    : `${word}: ${label}`;
}

export interface RadioOption<T extends string> {
  value: T;
  label: ReactNode;
  /** The picto variant draws this and puts the label in the tooltip. */
  icon?: ReactNode;
  /** A short value drawn as text on the plate — `24`, `1080p`, `30–40`. */
  short?: ReactNode;
  /** The word `short` draws, when it is not the label: the name starts with what is seen. */
  word?: string;
  description?: ReactNode;
  title?: string;
  disabled?: boolean;
  /** A state only this option has — the CRF gem grows while its slider moves. */
  className?: string;
}

export interface RadioGroupProps<T extends string> {
  value: T | null;
  options: ReadonlyArray<RadioOption<T>>;
  onChange: (value: T) => void;
  label: string;
  /**
   * `list` — a column of labelled radios.
   * `cards` — a row of pressable cards (onboarding, upload presets).
   * `pictos` — this product's own: icon plates with the label in a tooltip.
   */
  variant?: 'list' | 'cards' | 'pictos';
  /** A lone picto toggle: the container's border goes, per docs/DESIGN.md. */
  single?: boolean;
  disabled?: boolean;
  className?: string;
  /** Drawn under a picto group: what the current choice means, in words. */
  summary?: ReactNode;
  /** Picto group: what the setting does, shown to a keyboard on focus and read out after the name. */
  hint?: string;
}

export function RadioGroup<T extends string>({
  value,
  options,
  onChange,
  label,
  variant = 'list',
  single = false,
  disabled = false,
  className,
  summary,
  hint
}: RadioGroupProps<T>) {
  const name = useId();

  if (variant === 'pictos') {
    return (
      <>
        <ToggleButtonGroup
          selectionMode="single"
          disallowEmptySelection
          selectedKeys={value === null ? [] : [value]}
          onSelectionChange={keys => {
            const [first] = [...keys];
            if (first !== undefined) onChange(String(first) as T);
          }}
          isDisabled={disabled}
          aria-label={label}
          {...(hint && { 'aria-describedby': `${name}-hint`, [FOCUS_HINT]: hint })}
          className={uiClasses('pictos', { states: { single, disabled }, className })}
        >
          {options.map(option => (
            <TitledToggleButton
              key={option.value}
              id={option.value}
              isDisabled={option.disabled}
              isIconOnly={option.short === undefined}
              /* The name is the label; the tip may say more than the name does.
                 They were the same field once, which made the longer hint the
                 control's accessible name. */
              aria-label={spokenName(String(option.label), option.word)}
              title={option.title ?? String(option.label)}
              className={[
                option.value === value ? 'is-selected' : '',
                option.short !== undefined ? 'is-labeled' : '',
                option.className ?? ''
              ]
                .filter(Boolean)
                .join(' ')}
            >
              {option.short !== undefined ? option.short : option.icon}
            </TitledToggleButton>
          ))}
        </ToggleButtonGroup>
        {hint && (
          <span id={`${name}-hint`} hidden>
            {hint}
          </span>
        )}
        {summary && <span className="ui-pictos-summary">{summary}</span>}
      </>
    );
  }

  return (
    <div
      className={uiClasses('radio-group', {
        states: { disabled },
        className: [`ui-radio-group--${variant}`, className].filter(Boolean).join(' ')
      })}
      role="radiogroup"
      aria-label={label}
    >
      {options.map(option => (
        <label
          key={option.value}
          className={`ui-radio${option.value === value ? ' is-selected' : ''}`}
        >
          <input
            type="radio"
            name={name}
            value={option.value}
            checked={option.value === value}
            disabled={disabled || option.disabled}
            onChange={() => onChange(option.value)}
          />
          {option.icon && (
            <span className="ui-radio-icon" aria-hidden="true">
              {option.icon}
            </span>
          )}
          <span className="ui-radio-copy">
            <span className="ui-radio-label">{option.label}</span>
            {option.description && (
              <span className="ui-radio-description">{option.description}</span>
            )}
          </span>
        </label>
      ))}
    </div>
  );
}

export interface SliderProps {
  /** `lg`: a thick, short control for a value set by hand in a row (062 copy split). */
  size?: Extract<UiSize, 'sm' | 'md' | 'lg'>;
  /** A gradient track, as the quality slider uses. */
  gradient?: boolean;
  value?: number;
  defaultValue?: number;
  /** A pair of independently focusable thumbs for interval controls. */
  rangeValue?: readonly [number, number];
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  onChange?: (value: number) => void;
  onRangeChange?: (value: readonly [number, number]) => void;
  /** Fired once the drag settles — the expensive half of a live preview. */
  onChangeEnd?: (value: number) => void;
  onRangeChangeEnd?: (value: readonly [number, number]) => void;
  /**
   * Extra keys on the thumb, for a control whose step is not its keyboard step
   * — the transcript's scrubber drags by hundredths and seeks by seconds.
   *
   * Handled before the library's own keyboard, so a handler that calls
   * `stopPropagation` replaces the default movement rather than adding to it.
   * Both running is how three arrow presses became ten seconds instead of
   * fifteen.
   */
  onKeyDown?: (event: React.KeyboardEvent<HTMLDivElement>) => void;
  /** How the value is spoken (`aria-valuetext`): `{ style: 'unit', unit: 'percent' }` reads 50 as "50%". */
  formatOptions?: Intl.NumberFormatOptions;
  /** The spoken value in words, for a slider whose steps are places in a list (099: gigabytes). */
  valueText?: string;
  className?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
}

export function Slider({
  size = 'md',
  gradient = false,
  value,
  defaultValue,
  rangeValue,
  min,
  max,
  step,
  disabled,
  onChange,
  onRangeChange,
  onChangeEnd,
  onRangeChangeEnd,
  onKeyDown,
  formatOptions,
  valueText,
  className,
  ...props
}: SliderProps) {
  const root = useRef<HTMLDivElement>(null);
  // The library words the value itself and takes no other: its input is told after it has spoken.
  useLayoutEffect(() => {
    if (valueText !== undefined)
      root.current?.querySelector('input')?.setAttribute('aria-valuetext', valueText);
  }, [valueText, value]);
  const slider = (
    <HeroSlider
      {...props}
      ref={root}
      formatOptions={formatOptions}
      value={rangeValue ? [...rangeValue] : value}
      defaultValue={defaultValue}
      minValue={min}
      maxValue={max}
      step={step}
      isDisabled={disabled}
      onChange={next => {
        if (Array.isArray(next)) onRangeChange?.([next[0] ?? min ?? 0, next[1] ?? max ?? 0]);
        else onChange?.(next);
      }}
      onChangeEnd={next => {
        if (Array.isArray(next)) onRangeChangeEnd?.([next[0] ?? min ?? 0, next[1] ?? max ?? 0]);
        else onChangeEnd?.(next);
      }}
      className={uiClasses('slider', {
        size,
        states: { gradient, disabled },
        className: [className, rangeValue ? 'ui-slider--range' : ''].filter(Boolean).join(' ')
      })}
    >
      <HeroSlider.Track className="ui-slider-track">
        <HeroSlider.Fill className="ui-slider-fill" />
        {rangeValue ? (
          <>
            <HeroSlider.Thumb index={0} className="ui-slider-thumb" />
            <HeroSlider.Thumb index={1} className="ui-slider-thumb" />
          </>
        ) : (
          <HeroSlider.Thumb className="ui-slider-thumb" />
        )}
      </HeroSlider.Track>
    </HeroSlider>
  );

  if (!onKeyDown) return slider;

  /*
   * One wrapper, and only for the control that needs it.
   *
   * React Aria forwards a known list of props and drops the rest, so a capture
   * handler cannot be put on the slider, its track or its thumb. It has to sit
   * above them — which is the only way a control whose keyboard step is not its
   * drag step can replace the library's movement instead of adding to it.
   */
  return (
    <span className="ui-slider-keys" onKeyDownCapture={onKeyDown}>
      {slider}
    </span>
  );
}
