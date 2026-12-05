import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useI18n } from '../../i18n';
import { navigateTo } from '../../lib/navigation';
import {
  launchChipLabel,
  launchPath,
  parseTaskNote,
  useLaunchChipNames,
  type LaunchChipName,
  type TaskLaunchLink
} from './taskLaunchLinks';

/*
 * A task's brief with the launches in it as chips (owner, 2026-12-05): a launch's address
 * pasted into the brief reads as its offer and ad account, sits in the text like a word — typed
 * around, deleted with one key, dragged to another place — and a click opens the launch.
 *
 * What is edited is plain text: a chip is its address, and the brief is saved as written. The
 * field draws the text only when it comes from elsewhere (loaded, a newer version, undo); what
 * is typed is already on screen, and drawing it again would throw the caret away.
 */

const CHIP = 'data-launch';

const clean = (value: string) => value.replace(/\u00a0/gu, ' ').replace(/\r\n?/gu, '\n');

function isChip(node: Node): node is HTMLElement {
  return node instanceof HTMLElement && node.hasAttribute(CHIP) && node.dataset.url !== undefined;
}

/**
 * The text a piece of the field spells. A `<br>` is a line break, except the last one in the
 * field: a browser keeps one there so an empty last line can be seen, and it is not written.
 */
function textOf(
  root: Node,
  wholeField: boolean
): { text: string; foreign: boolean; chips: number } {
  let text = '';
  let foreign = false;
  let chips = 0;
  const walk = (node: Node) => {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) text += clean(child.textContent ?? '');
      else if (isChip(child)) {
        text += child.dataset.url;
        chips += 1;
      } else if (child instanceof HTMLBRElement) {
        if (!(wholeField && child === root.lastChild)) text += '\n';
      } else if (child instanceof HTMLElement) {
        // Markup the browser or a drop left behind (a line as a <div>, a bold run).
        foreign = true;
        const block = /^(DIV|P|LI|H[1-6])$/u.test(child.tagName);
        if (block && text && !text.endsWith('\n')) text += '\n';
        walk(child);
      }
    }
  };
  walk(root);
  return { text, foreign, chips };
}

function chipFor(
  link: TaskLaunchLink,
  teamId: string,
  name: LaunchChipName | undefined,
  fallback: string,
  missing: string
): HTMLAnchorElement {
  const element = document.createElement('a');
  element.setAttribute('contenteditable', 'false');
  element.className = 'task-launch-chip';
  element.href = launchPath(teamId, link.launchId);
  element.setAttribute(CHIP, link.launchId);
  element.dataset.url = link.url;
  label(element, name, fallback, missing);
  return element;
}

function label(
  element: HTMLElement,
  name: LaunchChipName | undefined,
  fallback: string,
  missing: string
) {
  const text = name === 'missing' ? missing : launchChipLabel(name, fallback);
  if (element.textContent !== text) element.textContent = text;
  element.toggleAttribute('data-missing', name === 'missing');
  element.title = element.dataset.url ?? '';
}

/** Where the caret is in the brief's text, counted the way the brief is written. */
function caretIn(root: HTMLElement): number | undefined {
  const selection = document.getSelection();
  const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
  if (!range || !root.contains(range.endContainer)) return undefined;
  const before = document.createRange();
  before.selectNodeContents(root);
  before.setEnd(range.endContainer, range.endOffset);
  return textOf(before.cloneContents(), false).text.length;
}

interface Snapshot {
  text: string;
  caret: number | undefined;
}

export function TaskNoteEditor({
  id,
  teamId,
  value,
  label: fieldLabel,
  placeholder,
  disabled,
  maxLength,
  className,
  onChange,
  onBlur,
  onOpenLaunch
}: {
  id?: string;
  teamId: string;
  value: string;
  label: string;
  placeholder?: string;
  disabled?: boolean;
  maxLength: number;
  className?: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  /** Before the launch opens: what is typed is saved, not left behind with the closing task. */
  onOpenLaunch?: () => void;
}) {
  const { t } = useI18n();
  const root = useRef<HTMLDivElement>(null);
  const shown = useRef<string | null>(null);
  const past = useRef<Snapshot[]>([]);
  const future = useRef<Snapshot[]>([]);
  const lastPush = useRef(0);
  const lastKind = useRef<'insert' | 'delete' | 'other'>('other');
  const dragged = useRef<Range | null>(null);
  const launchIds = useMemo(
    () =>
      parseTaskNote(value, teamId)
        .filter((part): part is TaskLaunchLink => typeof part !== 'string')
        .map(part => part.launchId),
    [value, teamId]
  );
  const nameOf = useLaunchChipNames(teamId, launchIds);
  const fallback = t('taskLaunchChip');
  const missing = t('taskLaunchChipMissing');

  /** Draw the text into the field; while it has focus, the caret comes back to `at`. */
  const draw = (text: string, at?: number) => {
    const element = root.current;
    if (!element) return;
    const nodes: Node[] = [];
    for (const part of parseTaskNote(text, teamId)) {
      if (typeof part !== 'string') {
        nodes.push(chipFor(part, teamId, nameOf(part.launchId), fallback, missing));
        continue;
      }
      part.split('\n').forEach((line, index) => {
        if (index > 0) nodes.push(document.createElement('br'));
        if (line) nodes.push(document.createTextNode(line));
      });
    }
    // A last empty line is seen only with a line after it.
    if (text.endsWith('\n')) nodes.push(document.createElement('br'));
    const focused = document.activeElement === element;
    element.replaceChildren(...nodes);
    if (!focused) return;
    const range = document.createRange();
    range.selectNodeContents(element);
    range.collapse(false);
    let left = at ?? Infinity;
    for (const node of nodes) {
      const size =
        node.nodeType === Node.TEXT_NODE
          ? (node.textContent ?? '').length
          : isChip(node)
            ? node.dataset.url!.length
            : 1;
      if (left > size || (left === size && node !== nodes.at(-1) && !isChip(node))) {
        left -= size;
        continue;
      }
      if (node.nodeType === Node.TEXT_NODE) range.setStart(node, left);
      else if (left === 0) range.setStartBefore(node);
      else range.setStartAfter(node);
      range.collapse(true);
      break;
    }
    const selection = document.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  };

  useLayoutEffect(() => {
    if (!root.current || shown.current === value) return;
    shown.current = value;
    draw(value);
  });

  // Names arrive after the chips are drawn; they are written into the chips in place.
  useEffect(() => {
    for (const element of root.current?.querySelectorAll<HTMLElement>(`[${CHIP}]`) ?? [])
      label(element, nameOf(element.getAttribute(CHIP)!), fallback, missing);
  });

  const commit = (text: string, caret: number | undefined, joinTyping: boolean) => {
    const previous = shown.current ?? '';
    if (text === previous) return;
    const now = Date.now();
    const kind = !joinTyping ? 'other' : text.length > previous.length ? 'insert' : 'delete';
    // Letters typed in a row are one step back, as in any text field; letters deleted after
    // them, and a paste or a new line, are steps of their own.
    if (
      kind === 'other' ||
      kind !== lastKind.current ||
      now - lastPush.current > 800 ||
      !past.current.length
    )
      past.current = [...past.current.slice(-99), { text: previous, caret }];
    lastKind.current = kind;
    lastPush.current = now;
    future.current = [];
    shown.current = text;
    onChange(text);
  };

  /** Read the field back into text and hand it up. */
  const read = (joinTyping = false) => {
    const element = root.current;
    if (!element) return;
    const caret = caretIn(element);
    const { text, foreign, chips } = textOf(element, true);
    if (text.length > maxLength) {
      // Longer than a brief may be: it stays as it was.
      draw(shown.current ?? '', Math.min(caret ?? 0, (shown.current ?? '').length));
      return;
    }
    const links = parseTaskNote(text, teamId).filter(part => typeof part !== 'string').length;
    // An address typed or dropped in becomes its chip; stray markup becomes text again.
    if (foreign || links !== chips || (!text && element.childNodes.length > 0)) draw(text, caret);
    commit(text, caret, joinTyping);
  };

  const restore = (from: typeof past, to: typeof future) => {
    const step = from.current.pop();
    if (!step) return;
    to.current.push({ text: shown.current ?? '', caret: caretIn(root.current!) });
    shown.current = step.text;
    draw(step.text, step.caret);
    onChange(step.text);
  };

  /** Plain text put where the caret is, or over what is selected; addresses become chips. */
  const insert = (raw: string, at?: Range) => {
    const element = root.current;
    if (!element || disabled) return;
    const selection = document.getSelection();
    let range = at ?? (selection?.rangeCount ? selection.getRangeAt(0) : null);
    if (!range || !element.contains(range.commonAncestorContainer)) {
      range = document.createRange();
      range.selectNodeContents(element);
      range.collapse(false);
    }
    const taken = textOf(range.cloneContents(), false).text.length;
    const room = maxLength - ((shown.current ?? '').length - taken);
    const text = [...clean(raw)].slice(0, Math.max(0, room)).join('');
    const before = document.createRange();
    before.selectNodeContents(element);
    before.setEnd(range.startContainer, range.startOffset);
    const start = textOf(before.cloneContents(), false).text.length;
    range.deleteContents();
    const fragment = document.createDocumentFragment();
    fragment.append(document.createTextNode(text));
    range.insertNode(fragment);
    element.normalize();
    const { text: next } = textOf(element, true);
    // Drawn again from the text: the addresses in what came in are chips, the caret after it.
    draw(next, start + text.length);
    commit(next, start, false);
  };

  const open = (launchId: string, newTab: boolean) => {
    const path = launchPath(teamId, launchId);
    if (newTab) {
      window.open(path, '_blank', 'noopener');
      return;
    }
    onOpenLaunch?.();
    navigateTo(path);
  };

  return (
    <div
      ref={root}
      id={id}
      role="textbox"
      aria-multiline="true"
      aria-label={fieldLabel}
      aria-readonly={disabled || undefined}
      aria-disabled={disabled || undefined}
      tabIndex={0}
      contentEditable={!disabled}
      suppressContentEditableWarning
      className={['task-note-field', className].filter(Boolean).join(' ')}
      data-placeholder={placeholder}
      onInput={event => {
        if (!(event.nativeEvent as InputEvent).isComposing) read(true);
      }}
      onCompositionEnd={() => read(true)}
      onBlur={onBlur}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return;
        const mod = event.metaKey || event.ctrlKey;
        if (mod && event.key.toLowerCase() === 'z') {
          // The browser's own undo does not know the text drawn here; one history for both.
          event.preventDefault();
          if (event.shiftKey) restore(future, past);
          else restore(past, future);
          return;
        }
        if (mod && event.key.toLowerCase() === 'y') {
          event.preventDefault();
          restore(future, past);
          return;
        }
        if (event.key === 'Enter') {
          event.preventDefault();
          insert('\n');
        }
      }}
      onPaste={event => {
        event.preventDefault();
        insert(event.clipboardData.getData('text/plain'));
      }}
      onCopy={event => {
        const selection = document.getSelection();
        if (!selection?.rangeCount) return;
        event.preventDefault();
        event.clipboardData.setData(
          'text/plain',
          textOf(selection.getRangeAt(0).cloneContents(), false).text
        );
      }}
      onCut={event => {
        const selection = document.getSelection();
        if (!selection?.rangeCount) return;
        event.preventDefault();
        const range = selection.getRangeAt(0);
        event.clipboardData.setData('text/plain', textOf(range.cloneContents(), false).text);
        if (disabled) return;
        range.deleteContents();
        read();
      }}
      onClick={event => {
        const chip = (event.target as Element).closest?.<HTMLElement>(`[${CHIP}]`);
        if (!chip) return;
        event.preventDefault();
        open(chip.getAttribute(CHIP)!, event.metaKey || event.ctrlKey);
      }}
      onDragStart={event => {
        if (disabled) return;
        const chip = (event.target as Element).closest?.<HTMLElement>(`[${CHIP}]`);
        const selection = document.getSelection();
        if (chip) {
          // A chip is moved, not copied as a link: it is the piece of text being dragged.
          const range = document.createRange();
          range.selectNode(chip);
          dragged.current = range;
          event.dataTransfer.setData('text/plain', chip.dataset.url ?? '');
          event.dataTransfer.effectAllowed = 'move';
        } else if (selection?.rangeCount) dragged.current = selection.getRangeAt(0).cloneRange();
      }}
      onDragEnd={() => {
        dragged.current = null;
      }}
      onDragOver={event => {
        if (!disabled) event.preventDefault();
      }}
      onDrop={event => {
        event.preventDefault();
        const element = root.current;
        if (!element || disabled) return;
        const at = rangeAt(event.clientX, event.clientY);
        if (!at || !element.contains(at.startContainer)) return;
        const moving = dragged.current;
        dragged.current = null;
        if (moving && element.contains(moving.commonAncestorContainer)) {
          // Dropped inside what is moved: nothing moves.
          if (moving.isPointInRange(at.startContainer, at.startOffset)) return;
          const fragment = moving.extractContents();
          at.insertNode(fragment);
          read();
          return;
        }
        insert(event.dataTransfer.getData('text/plain'), at);
      }}
    />
  );
}

function rangeAt(x: number, y: number): Range | null {
  const legacy = document as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  if (legacy.caretRangeFromPoint) return legacy.caretRangeFromPoint(x, y);
  const position = (
    document as Document & {
      caretPositionFromPoint?: (
        x: number,
        y: number
      ) => { offsetNode: Node; offset: number } | null;
    }
  ).caretPositionFromPoint?.(x, y);
  if (!position) return null;
  const range = document.createRange();
  range.setStart(position.offsetNode, position.offset);
  range.collapse(true);
  return range;
}

/** The brief as read on a card: its launches as chips that do not open anything themselves. */
export function TaskNoteText({ teamId, text }: { teamId: string; text: string }) {
  const { t } = useI18n();
  const parts = useMemo(() => parseTaskNote(text, teamId), [text, teamId]);
  const nameOf = useLaunchChipNames(
    teamId,
    parts
      .filter((part): part is TaskLaunchLink => typeof part !== 'string')
      .map(part => part.launchId)
  );
  return (
    <>
      {parts.map((part, index) => {
        if (typeof part === 'string') return part;
        const name = nameOf(part.launchId);
        return (
          <span
            key={index}
            className="task-launch-chip"
            data-missing={name === 'missing' || undefined}
            title={part.url}
          >
            {name === 'missing'
              ? t('taskLaunchChipMissing')
              : launchChipLabel(name, t('taskLaunchChip'))}
          </span>
        );
      })}
    </>
  );
}
