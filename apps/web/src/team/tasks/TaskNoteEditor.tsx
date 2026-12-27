import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { CalendarClock, Check, Copy, File, Film, Folder, Link2 } from 'lucide-react';
import { IconButton } from '../../components/ui/index';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { useI18n } from '../../i18n';
import { navigateTo } from '../../lib/navigation';
import {
  copyText,
  externalChipLabel,
  isExternalLink,
  isLaunchLink,
  isThingLink,
  launchChipLabel,
  launchPath,
  parseTaskNote,
  partText,
  thingPath,
  useLaunchChipNames,
  type LaunchChipName,
  type TaskLaunchLink,
  type TaskThingLink
} from './taskLaunchLinks';
import { trackTaskBriefCopied } from './taskAnalytics';
import { useThingChipNames, type ThingChipName, type ThingIcon } from './taskThingNames';

/*
 * A task's brief with the launches in it as chips (owner, 2026-12-05): a launch's address
 * pasted into the brief reads as its offer and ad account, sits in the text like a word — typed
 * around, deleted with one key, dragged to another place — and a click opens the launch.
 *
 * What is edited is plain text: a chip is its address, and the brief is saved as written. The
 * field draws the text only when it comes from elsewhere (loaded, a newer version, undo); what
 * is typed is already on screen, and drawing it again would throw the caret away.
 *
 * A long address that is no launch of this space is a chip too (2026-12-20): its domain and the
 * start of its path, a click copies the whole address, a double click turns it back into text
 * until the field is left. Hovering a paragraph offers to copy that paragraph.
 */

const CHIP = 'data-launch';
const LINK = 'data-link';
const THING = 'data-thing';
const CHIP_SELECTOR = `[${CHIP}],[${LINK}],[${THING}]`;
const DONE_MS = 1_200;

const clean = (value: string) => value.replace(/\u00a0/gu, ' ').replace(/\r\n?/gu, '\n');

function isChip(node: Node): node is HTMLElement {
  return (
    node instanceof HTMLElement &&
    (node.hasAttribute(CHIP) || node.hasAttribute(LINK) || node.hasAttribute(THING)) &&
    node.dataset.url !== undefined
  );
}

const SVG =
  '<svg class="task-link-chip-icon {c}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">';
const ICONS = {
  link: `${SVG.replace('{c}', 'is-link')}<path d="M9 17H7A5 5 0 0 1 7 7h2"/><path d="M15 7h2a5 5 0 1 1 0 10h-2"/><line x1="8" x2="16" y1="12" y2="12"/></svg>`,
  copy: `${SVG.replace('{c}', 'is-copy')}<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>`,
  done: `${SVG.replace('{c}', 'is-done')}<path d="M20 6 9 17l-5-5"/></svg>`,
  file: `${SVG.replace('{c}', 'is-thing')}<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/></svg>`,
  folder: `${SVG.replace('{c}', 'is-thing')}<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>`,
  project: `${SVG.replace('{c}', 'is-thing')}<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M7 3v18"/><path d="M3 7.5h4"/><path d="M3 12h18"/><path d="M3 16.5h4"/><path d="M17 3v18"/><path d="M17 7.5h4"/><path d="M17 16.5h4"/></svg>`,
  catalog: `${SVG.replace('{c}', 'is-thing')}<path d="M16 14v2.2l1.6 1"/><path d="M16 2v3"/><path d="M21 7.338V5a2 2 0 00-2-2H5a2 2 0 00-2 2v14a2 2 0 002 2h2.338"/><path d="M3 9h5.859"/><path d="M8 2v3"/><circle cx="16" cy="16" r="6"/></svg>`
};

const THING_ICON: Record<TaskThingLink['thing'], ThingIcon> = {
  item: 'file',
  folder: 'folder',
  project: 'project',
  catalog: 'catalog'
};

/** A file, folder, project or catalog of this space drawn as a chip: its kind's mark and its name. */
function thingChipFor(link: TaskThingLink, name: ThingChipName | undefined): HTMLAnchorElement {
  const element = document.createElement('a');
  element.setAttribute('contenteditable', 'false');
  element.className = 'task-launch-chip task-thing-chip';
  element.href = thingPath(link);
  element.setAttribute(THING, link.thing);
  element.dataset.url = link.url;
  element.title = link.url;
  labelThing(element, name);
  return element;
}

/** Writes the kind's mark and the name into a chip; a thing that is gone has the mark alone. */
function labelThing(element: HTMLElement, name: ThingChipName | undefined) {
  const icon =
    name && name !== 'missing'
      ? name.icon
      : THING_ICON[element.getAttribute(THING) as TaskThingLink['thing']];
  const text = name && name !== 'missing' ? name.label : '';
  element.toggleAttribute('data-missing', name === 'missing');
  if (element.dataset.icon !== icon) {
    element.dataset.icon = icon;
    // Fixed markup only; the name goes in as text.
    element.innerHTML = `${ICONS[icon]}<span class="task-link-chip-label"></span>`;
  }
  const label = element.querySelector('.task-link-chip-label')!;
  if (label.textContent !== text) label.textContent = text;
}

/** A long address drawn as a chip: its domain and start, and the copy mark. */
function linkChipFor(url: string, copyLabel: string): HTMLElement {
  const element = document.createElement('span');
  element.setAttribute('contenteditable', 'false');
  element.setAttribute('role', 'button');
  element.setAttribute('aria-label', copyLabel);
  element.draggable = true;
  element.className = 'task-launch-chip task-link-chip';
  element.setAttribute(LINK, '');
  element.dataset.url = url;
  element.title = url;
  // Fixed markup only; the address itself goes in as text.
  element.innerHTML = `${ICONS.link}<span class="task-link-chip-label"></span>${ICONS.copy}${ICONS.done}`;
  element.querySelector('.task-link-chip-label')!.textContent = externalChipLabel(url);
  return element;
}

/** The paragraphs of the field: runs of lines between empty lines, as groups of its nodes. */
function paragraphsOf(root: HTMLElement): Node[][] {
  const groups: Node[][] = [];
  let current: Node[] = [];
  let breaks: Node[] = [];
  for (const node of root.childNodes) {
    if (node instanceof HTMLBRElement) {
      breaks.push(node);
      continue;
    }
    if (breaks.length >= 2) {
      if (current.length) groups.push(current);
      current = [];
    } else current.push(...breaks);
    breaks = [];
    current.push(node);
  }
  if (current.length) groups.push(current);
  return groups;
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

/** The share of the limit from which the counter is shown. */
const LIMIT_NEAR = 0.9;

function formatCount(count: number, language: string): string {
  return new Intl.NumberFormat(language).format(count);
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
  const { t, language } = useI18n();
  /** The last paste or keystroke that did not fit: the counter shows its limit state. */
  const [hitLimit, setHitLimit] = useState(false);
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
        .filter(isLaunchLink)
        .map(part => part.launchId),
    [value, teamId]
  );
  const nameOf = useLaunchChipNames(teamId, launchIds);
  const things = useMemo(() => parseTaskNote(value, teamId).filter(isThingLink), [value, teamId]);
  const thingNameOf = useThingChipNames(teamId, things);
  const unfolded = useRef(false);
  const wrap = useRef<HTMLDivElement>(null);
  const copyLabel = t('taskLinkChipCopy');
  const [paragraph, setParagraph] = useState<{ top: number; text: string } | null>(null);
  const [paragraphCopied, setParagraphCopied] = useState(false);
  const fallback = t('taskLaunchChip');
  const missing = t('taskLaunchChipMissing');

  /** The brief's parts with where they stand; an address being edited stays text. */
  const pieces = (text: string, caret: number | undefined) => {
    let end = 0;
    return parseTaskNote(text, teamId).map(part => {
      const start = end;
      end += partText(part).length;
      const plain =
        unfolded.current &&
        isExternalLink(part) &&
        caret !== undefined &&
        caret >= start &&
        caret <= end;
      return { part, start, end, plain };
    });
  };

  /** Draw the text into the field; while it has focus, the caret comes back to `at`. */
  const draw = (text: string, at?: number) => {
    const element = root.current;
    if (!element) return;
    const nodes: Node[] = [];
    for (const { part, plain } of pieces(text, at)) {
      if (isLaunchLink(part)) {
        nodes.push(chipFor(part, teamId, nameOf(part.launchId), fallback, missing));
        continue;
      }
      if (isThingLink(part)) {
        nodes.push(thingChipFor(part, thingNameOf(part)));
        continue;
      }
      if (isExternalLink(part) && !plain) {
        nodes.push(linkChipFor(part.external, copyLabel));
        continue;
      }
      partText(part)
        .split('\n')
        .forEach((line, index) => {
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
    // Somebody else's words: a step back from here would take them away with one's own.
    past.current = [];
    future.current = [];
    draw(value);
  });

  // Names arrive after the chips are drawn; they are written into the chips in place.
  useEffect(() => {
    for (const element of root.current?.querySelectorAll<HTMLElement>(`[${CHIP}]`) ?? [])
      label(element, nameOf(element.getAttribute(CHIP)!), fallback, missing);
    for (const element of root.current?.querySelectorAll<HTMLElement>(`[${THING}]`) ?? []) {
      const link = things.find(entry => entry.url === element.dataset.url);
      if (link) labelThing(element, thingNameOf(link));
    }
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
    if (text.length < maxLength) setHitLimit(false);
    onChange(text);
  };

  /** Read the field back into text and hand it up. */
  const read = (joinTyping = false) => {
    const element = root.current;
    if (!element) return;
    const caret = caretIn(element);
    const { text, foreign, chips } = textOf(element, true);
    if (text.length > maxLength) {
      // Longer than a brief may be: it stays as it was, and the counter says why.
      setHitLimit(true);
      draw(shown.current ?? '', Math.min(caret ?? 0, (shown.current ?? '').length));
      return;
    }
    const links = pieces(text, caret).filter(
      piece => typeof piece.part !== 'string' && !piece.plain
    ).length;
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
    const whole = [...clean(raw)];
    const text = whole.slice(0, Math.max(0, room)).join('');
    const cut = whole.length > Math.max(0, room);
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
    // Part of what came in did not fit: said with the number, not by cutting it quietly.
    if (cut) setHitLimit(true);
  };

  const open = (path: string, newTab: boolean) => {
    if (newTab) {
      window.open(path, '_blank', 'noopener');
      return;
    }
    onOpenLaunch?.();
    navigateTo(path);
  };

  /** Copies an address chip's whole address; the chip shows a tick for a moment. */
  const copyLink = async (chip: HTMLElement) => {
    if (await copyText(chip.dataset.url ?? '')) {
      trackTaskBriefCopied('chip');
      chip.setAttribute('data-copied', '');
      window.setTimeout(() => chip.removeAttribute('data-copied'), DONE_MS);
      // The press left the chip selected, blue, with a caret mark over it; the copy is done.
      const selection = document.getSelection();
      if (selection?.rangeCount && root.current?.contains(selection.anchorNode)) {
        selection.removeAllRanges();
      }
      return;
    }
    // No clipboard for the page: the address is selected, ready for the keys.
    const range = document.createRange();
    range.selectNode(chip);
    const selection = document.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  };

  /** A double click turns an address back into text, for as long as the field is in use. */
  const unfold = (chip: HTMLElement) => {
    const element = root.current;
    if (!element || disabled) return;
    const before = document.createRange();
    before.selectNodeContents(element);
    before.setEndBefore(chip);
    const end = textOf(before.cloneContents(), false).text.length + (chip.dataset.url ?? '').length;
    unfolded.current = true;
    element.focus();
    draw(shown.current ?? '', end);
  };

  /** The paragraph under the pointer, and where its copy button goes. */
  const track = (event: MouseEvent<HTMLElement>) => {
    const element = root.current;
    const frame = wrap.current;
    if (!element || !frame || (event.target as Element).closest('.task-note-copy')) return;
    const top = frame.getBoundingClientRect().top;
    for (const group of paragraphsOf(element)) {
      const range = document.createRange();
      range.setStartBefore(group[0]!);
      range.setEndAfter(group.at(-1)!);
      const box = range.getBoundingClientRect?.();
      if (!box || event.clientY < box.top || event.clientY > box.bottom) continue;
      const text = textOf(range.cloneContents(), false).text;
      setParagraph(current =>
        current && current.text === text && current.top === box.top - top
          ? current
          : { top: box.top - top, text }
      );
      return;
    }
    setParagraph(null);
  };

  const counting = hitLimit || value.length >= maxLength * LIMIT_NEAR;
  const atLimit = hitLimit || value.length >= maxLength;
  return (
    <div
      ref={wrap}
      className="task-note-wrap"
      onMouseMove={track}
      onMouseLeave={() => setParagraph(null)}
    >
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
        onBlur={() => {
          if (unfolded.current) {
            unfolded.current = false;
            draw(shown.current ?? '');
          }
          onBlur?.();
        }}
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
          const link = (event.target as Element).closest?.<HTMLElement>(`[${LINK}]`);
          if (link) {
            event.preventDefault();
            void copyLink(link);
            return;
          }
          const thing = (event.target as Element).closest?.<HTMLAnchorElement>(`[${THING}]`);
          if (thing) {
            event.preventDefault();
            open(thing.getAttribute('href') ?? '', event.metaKey || event.ctrlKey);
            return;
          }
          const chip = (event.target as Element).closest?.<HTMLElement>(`[${CHIP}]`);
          if (!chip) return;
          event.preventDefault();
          open(launchPath(teamId, chip.getAttribute(CHIP)!), event.metaKey || event.ctrlKey);
        }}
        onDoubleClick={event => {
          const link = (event.target as Element).closest?.<HTMLElement>(`[${LINK}]`);
          if (link) unfold(link);
        }}
        onDragStart={event => {
          if (disabled) return;
          const chip = (event.target as Element).closest?.<HTMLElement>(CHIP_SELECTOR);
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
      {/* The brief's length, only when it is near the limit (089): «9 240 / 10 000». */}
      <p className="task-note-counter" aria-live="polite" data-limit={atLimit ? '' : undefined}>
        {counting
          ? `${formatCount(value.length, language)} / ${formatCount(maxLength, language)}`
          : null}
      </p>
      {paragraph && (
        <div className="task-note-copy" style={{ top: paragraph.top }}>
          <IconButton
            size="xs"
            variant="ghost"
            color="neutral"
            label={t('taskNoteCopyParagraph')}
            onClick={async () => {
              if (!(await copyText(paragraph.text))) return;
              trackTaskBriefCopied('paragraph');
              setParagraphCopied(true);
              window.setTimeout(() => setParagraphCopied(false), DONE_MS);
            }}
          >
            {paragraphCopied ? (
              <Check size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            ) : (
              <Copy size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            )}
          </IconButton>
        </div>
      )}
    </div>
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

/** An address's chip on a card: a click copies it and does not open the task. */
function ExternalChip({ url }: { url: string }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return (
    <button
      type="button"
      className="task-launch-chip task-link-chip"
      data-copied={copied || undefined}
      title={url}
      aria-label={t('taskLinkChipCopy')}
      onKeyDown={event => event.stopPropagation()}
      onClick={async event => {
        event.stopPropagation();
        if (!(await copyText(url))) return;
        trackTaskBriefCopied('chip');
        setCopied(true);
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setCopied(false), DONE_MS);
      }}
    >
      <Link2 className="task-link-chip-icon is-link" strokeWidth={ICON_STROKE} aria-hidden="true" />
      <span className="task-link-chip-label">{externalChipLabel(url)}</span>
      <Copy className="task-link-chip-icon is-copy" strokeWidth={ICON_STROKE} aria-hidden="true" />
      <Check className="task-link-chip-icon is-done" strokeWidth={ICON_STROKE} aria-hidden="true" />
    </button>
  );
}

const THING_MARK = { file: File, folder: Folder, project: Film, catalog: CalendarClock } as const;

/** The brief as read on a card: its launches as chips that do not open anything themselves. */
export function TaskNoteText({ teamId, text }: { teamId: string; text: string }) {
  const { t } = useI18n();
  const parts = useMemo(() => parseTaskNote(text, teamId), [text, teamId]);
  const nameOf = useLaunchChipNames(
    teamId,
    parts.filter(isLaunchLink).map(part => part.launchId)
  );
  const thingNameOf = useThingChipNames(teamId, parts.filter(isThingLink));
  return (
    <>
      {parts.map((part, index) => {
        if (typeof part === 'string') return part;
        if (isExternalLink(part)) return <ExternalChip key={index} url={part.external} />;
        if (isThingLink(part)) {
          const name = thingNameOf(part);
          const Mark = THING_MARK[name && name !== 'missing' ? name.icon : THING_ICON[part.thing]];
          return (
            <span
              key={index}
              className="task-launch-chip task-thing-chip"
              data-missing={name === 'missing' || undefined}
              title={part.url}
            >
              <Mark
                className="task-link-chip-icon is-thing"
                strokeWidth={ICON_STROKE}
                aria-hidden="true"
              />
              <span className="task-link-chip-label">
                {name && name !== 'missing' ? name.label : ''}
              </span>
            </span>
          );
        }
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
