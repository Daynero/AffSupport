import { Braces } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { LaunchNameBlock } from '@video-compressor/shared';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { Button, DropdownMenu } from '../../components/ui/index';
import { useI18n } from '../../i18n';

type FieldBlock<Field extends string> = Extract<LaunchNameBlock<Field>, { kind: 'field' }>;
/** A template read as text: literal runs and the variables between them. */
export type TemplatePart<Field extends string> = string | FieldBlock<Field>;

const BLOCK_TEXT_LIMIT = 256;

function chunks(text: string): string[] {
  const points = [...text];
  const result: string[] = [];
  for (let start = 0; start < points.length; start += BLOCK_TEXT_LIMIT)
    result.push(points.slice(start, start + BLOCK_TEXT_LIMIT).join(''));
  return result;
}

/**
 * Literal text typed or pasted between two variables. Spaces at its edges become separators,
 * which the name drops next to an empty variable, so «{Офер} {Бюджет}» never leaves a double or
 * dangling space when the offer is missing; everything else is kept as written (079 US3.11).
 */
export function literalBlocks<Field extends string>(text: string): LaunchNameBlock<Field>[] {
  if (!text) return [];
  const [, lead = '', core = '', trail = ''] = /^(\s*)([\s\S]*?)(\s*)$/u.exec(text) ?? [];
  const separators = (value: string) =>
    chunks(value).map(part => ({ kind: 'separator', text: part }) as const);
  if (!core) return separators(text);
  return [
    ...separators(lead),
    ...chunks(core).map(part => ({ kind: 'text', text: part }) as const),
    ...separators(trail)
  ];
}

/** Maximal runs of literal blocks, with the text each run spells. */
function literalRuns<Field extends string>(blocks: readonly LaunchNameBlock<Field>[]) {
  const runs: { text: string; blocks: LaunchNameBlock<Field>[] }[] = [];
  let run: { text: string; blocks: LaunchNameBlock<Field>[] } | null = null;
  for (const block of blocks) {
    if (block.kind === 'field') {
      run = null;
      continue;
    }
    if (!run) runs.push((run = { text: '', blocks: [] }));
    run.text += block.text;
    run.blocks.push(block);
  }
  return runs;
}

/**
 * Text and variables back into blocks. A run whose text did not change keeps the blocks it had,
 * so typing in one place never reshapes a separator or a text block somewhere else, and the
 * builder below keeps its order, identity and formats.
 */
export function blocksFromParts<Field extends string>(
  parts: readonly TemplatePart<Field>[],
  previous: readonly LaunchNameBlock<Field>[]
): LaunchNameBlock<Field>[] {
  const old = literalRuns(previous);
  const used = new Set<number>();
  const result: LaunchNameBlock<Field>[] = [];
  let text = '';
  let runIndex = 0;
  const flush = () => {
    if (!text) return;
    const same = old.findIndex((run, index) => !used.has(index) && run.text === text);
    const preferred =
      old[runIndex] && !used.has(runIndex) && old[runIndex]!.text === text ? runIndex : same;
    if (preferred >= 0) {
      used.add(preferred);
      result.push(...old[preferred]!.blocks);
    } else result.push(...literalBlocks<Field>(text));
    text = '';
    runIndex += 1;
  };
  for (const part of parts) {
    if (typeof part === 'string') text += part;
    else {
      flush();
      result.push(part);
    }
  }
  flush();
  return result;
}

/**
 * Pasted text with variables written as `{Креатив}`. A brace whose name is not a variable stays
 * literal, so a finished name from Ads Manager pastes as itself.
 */
export function partsFromText<Field extends string>(
  text: string,
  fieldFor: (name: string) => Field | undefined
): TemplatePart<Field>[] {
  const parts: TemplatePart<Field>[] = [];
  let last = 0;
  for (const match of text.matchAll(/\{([^{}]+)\}/gu)) {
    const field = fieldFor(match[1]!.trim());
    if (!field) continue;
    if (match.index > last) parts.push(text.slice(last, match.index));
    parts.push({ kind: 'field', field });
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

const clean = (value: string) => value.replace(/[\r\n\t]+/gu, ' ').replace(/\u00a0/gu, ' ');

/**
 * The template as one line of text (079 US3.11): paste a finished name, put the caret between
 * any two letters or select a piece, and insert a variable there. The text splits around it.
 * It is the same template the builder shows; an edit in either is seen in the other at once.
 */
export function LaunchNameTemplateText<Field extends string>({
  blocks,
  fields,
  example,
  editable,
  labelOf,
  highlighted,
  onHover,
  onChange,
  onUndo
}: {
  blocks: LaunchNameBlock<Field>[];
  fields: readonly Field[];
  example: Record<Field, string>;
  editable: boolean;
  /** What a variable is called, as the builder calls it. */
  labelOf: (field: Field) => string;
  /** The index of the block the pointer is on, here or in the builder. */
  highlighted: number | null;
  onHover: (index: number | null) => void;
  onChange: (blocks: LaunchNameBlock<Field>[]) => void;
  onUndo: () => void;
}) {
  const { t } = useI18n();
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const caret = useRef<Range | null>(null);
  const shown = useRef<LaunchNameBlock<Field>[] | null>(null);
  const [menu, setMenu] = useState(false);

  const chip = (field: Field, index?: number) => {
    const element = document.createElement('span');
    element.contentEditable = 'false';
    element.className = 'launch-name-variable';
    element.dataset.field = field;
    if (index !== undefined) element.dataset.index = String(index);
    element.title = example[field] ?? '';
    element.textContent = labelOf(field);
    return element;
  };

  /**
   * Draw the blocks into the line. A caret given as a position (letters and variables before it)
   * comes back there; otherwise, while the line has focus, typing goes on at the end.
   */
  const draw = (next: readonly LaunchNameBlock<Field>[], at?: number) => {
    const element = root.current;
    if (!element) return;
    const nodes: Node[] = [];
    let text = '';
    next.forEach((block, index) => {
      if (block.kind !== 'field') {
        text += block.text;
        return;
      }
      if (text) nodes.push(document.createTextNode(text));
      text = '';
      nodes.push(chip(block.field, index));
    });
    if (text) nodes.push(document.createTextNode(text));
    const focused = document.activeElement === element;
    element.replaceChildren(...nodes);
    caret.current = null;
    if (!focused) return;
    const range = document.createRange();
    range.selectNodeContents(element);
    range.collapse(false);
    let left = at ?? Infinity;
    for (const node of nodes) {
      const size = node.nodeType === Node.TEXT_NODE ? (node.textContent ?? '').length : 1;
      if (left > size) {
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
    caret.current = range.cloneRange();
  };

  /** Where the caret is, as letters and variables before it. */
  const caretAt = (element: HTMLElement) => {
    const selection = document.getSelection();
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
    if (!range || !element.contains(range.endContainer)) return undefined;
    const before = document.createRange();
    before.selectNodeContents(element);
    before.setEnd(range.endContainer, range.endOffset);
    let count = 0;
    const walk = (node: Node) => {
      for (const child of node.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) count += clean(child.textContent ?? '').length;
        else if (child instanceof HTMLElement && child.dataset.field) count += 1;
        else walk(child);
      }
    };
    walk(before.cloneContents());
    return count;
  };

  // Draw the blocks only when they came from elsewhere; what was typed is already on screen,
  // and redrawing it would throw the caret away. A redraw under the caret (Cmd+Z here) keeps
  // typing at the end.
  useLayoutEffect(() => {
    if (!root.current || shown.current === blocks) return;
    shown.current = blocks;
    draw(blocks);
  });

  useEffect(() => {
    for (const element of root.current?.querySelectorAll<HTMLElement>('[data-field]') ?? [])
      element.toggleAttribute(
        'data-highlighted',
        highlighted !== null && element.dataset.index === String(highlighted)
      );
  });

  useEffect(() => {
    const remember = () => {
      const selection = document.getSelection();
      const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
      if (range && root.current?.contains(range.commonAncestorContainer))
        caret.current = range.cloneRange();
    };
    document.addEventListener('selectionchange', remember);
    return () => document.removeEventListener('selectionchange', remember);
  }, []);

  /** Read the line back into blocks and hand them up. */
  const read = () => {
    const element = root.current;
    if (!element) return;
    const previous = shown.current ?? blocks;
    const parts: TemplatePart<Field>[] = [];
    const chips: { element: HTMLElement; block: FieldBlock<Field> }[] = [];
    const taken = new Set<FieldBlock<Field>>();
    // Markup the browser left in the line (a dropped bold run, a <br> after clearing it).
    let foreign = false;
    const walk = (node: Node) => {
      for (const child of node.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) parts.push(clean(child.textContent ?? ''));
        else if (child instanceof HTMLElement && child.dataset.field) {
          const known = previous[Number(child.dataset.index)];
          // A variable dragged as a copy is a new block, not a second place for the same one.
          const block =
            child.dataset.index !== undefined &&
            known?.kind === 'field' &&
            known.field === child.dataset.field &&
            !taken.has(known)
              ? known
              : ({ kind: 'field', field: child.dataset.field as Field } as FieldBlock<Field>);
          taken.add(block);
          parts.push(block);
          chips.push({ element: child, block });
        } else if (child instanceof HTMLElement) {
          foreign = true;
          walk(child);
        }
      }
    };
    walk(element);
    const all = blocksFromParts(parts, previous);
    const next = all.slice(0, 100);
    const same = JSON.stringify(next) === JSON.stringify(previous);
    if (foreign || next.length < all.length) {
      // The line no longer shows the blocks as they are: draw them again, caret where it was.
      draw(next, caretAt(element));
      shown.current = same ? previous : next;
      if (!same) onChange(next);
      return;
    }
    // Nothing changed: what is shown stays the blocks it shows, so nothing redraws it later.
    if (same) return;
    for (const { element: chipElement, block } of chips) {
      const index = next.indexOf(block);
      if (index >= 0) chipElement.dataset.index = String(index);
    }
    shown.current = next;
    onChange(next);
  };

  const fieldFor = (name: string) => {
    const wanted = name.toLocaleLowerCase();
    return fields.find(
      field => labelOf(field).toLocaleLowerCase() === wanted || field.toLowerCase() === wanted
    );
  };

  /** Put nodes where the caret was, or over what was selected, and keep typing after them. */
  const place = (nodes: Node[]) => {
    const element = root.current;
    if (!element) return;
    element.focus();
    let range = caret.current;
    if (!range || !element.contains(range.commonAncestorContainer)) {
      range = document.createRange();
      range.selectNodeContents(element);
      range.collapse(false);
    }
    range.deleteContents();
    const fragment = document.createDocumentFragment();
    nodes.forEach(node => fragment.append(node));
    const last = nodes.at(-1);
    range.insertNode(fragment);
    if (last) range.setStartAfter(last);
    range.collapse(true);
    const selection = document.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    caret.current = range.cloneRange();
    read();
  };

  /**
   * The menu hands focus back to its button when it closes; take it back to the line, caret
   * right after the variable, so the next letters typed land there.
   */
  const returnToLine = (unlessMoved = false) => {
    window.setTimeout(() => {
      const element = root.current;
      const range = caret.current;
      if (!element || !range) return;
      // Closed by a click elsewhere: focus went where the person wanted it.
      const left = document.activeElement;
      if (unlessMoved && left && left !== document.body && left !== button.current) return;
      element.focus();
      const selection = document.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    });
  };

  const textOf = (fragment: DocumentFragment) => {
    let text = '';
    const walk = (node: Node) => {
      for (const child of node.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) text += child.textContent ?? '';
        else if (child instanceof HTMLElement && child.dataset.field)
          text += `{${labelOf(child.dataset.field as Field)}}`;
        else walk(child);
      }
    };
    walk(fragment);
    return clean(text);
  };

  return (
    <div className="launch-name-text">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3>{t('launchNameTemplateText')}</h3>
        {editable && (
          <span className="text-caption text-ink-muted">{t('launchNameTemplateTextHint')}</span>
        )}
      </div>
      <div className="launch-name-text-row">
        <div
          ref={root}
          role="textbox"
          aria-label={t('launchNameTemplateText')}
          aria-readonly={!editable || undefined}
          tabIndex={0}
          contentEditable={editable}
          suppressContentEditableWarning
          spellCheck={false}
          className="launch-name-text-field"
          data-placeholder={t('launchNameTemplateTextPlaceholder')}
          onInput={event => {
            if (!(event.nativeEvent as InputEvent).isComposing) read();
          }}
          onCompositionEnd={read}
          onKeyDown={event => {
            if (event.key === 'Enter') event.preventDefault();
            // «{» is how a variable starts in pasted text; typed, it opens the list right here.
            if (event.key === '{' && editable && blocks.length < 100) {
              event.preventDefault();
              setMenu(true);
            }
            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
              // The browser's own undo does not know what the builder did; one history for both.
              event.preventDefault();
              if (!event.shiftKey) onUndo();
            }
          }}
          onPaste={event => {
            event.preventDefault();
            if (!editable) return;
            const parts = partsFromText(clean(event.clipboardData.getData('text/plain')), fieldFor);
            place(
              parts.map(part =>
                typeof part === 'string' ? document.createTextNode(part) : chip(part.field)
              )
            );
          }}
          onCopy={event => {
            const selection = document.getSelection();
            if (!selection?.rangeCount) return;
            event.preventDefault();
            event.clipboardData.setData(
              'text/plain',
              textOf(selection.getRangeAt(0).cloneContents())
            );
          }}
          onCut={event => {
            const selection = document.getSelection();
            if (!selection?.rangeCount) return;
            event.preventDefault();
            const range = selection.getRangeAt(0);
            event.clipboardData.setData('text/plain', textOf(range.cloneContents()));
            if (!editable) return;
            range.deleteContents();
            read();
          }}
          onPointerOver={event => {
            const target = (event.target as Element).closest<HTMLElement>('[data-field]');
            onHover(target?.dataset.index !== undefined ? Number(target.dataset.index) : null);
          }}
          onPointerLeave={() => onHover(null)}
        />
        {editable && (
          <Button
            ref={button}
            size="sm"
            variant="outline"
            aria-haspopup="menu"
            aria-expanded={menu}
            disabled={blocks.length >= 100}
            onClick={() => setMenu(!menu)}
          >
            <Braces size={ICON_SIZE} strokeWidth={ICON_STROKE} />
            {t('launchNameInsertVariable')}
          </Button>
        )}
      </div>
      <DropdownMenu
        open={menu}
        onClose={() => {
          setMenu(false);
          // Escape after «{» typed in the line goes back to typing there, not to the button.
          returnToLine(true);
        }}
        anchor={button}
        label={t('launchNameInsertVariable')}
        items={fields.map(field => ({
          id: field,
          label: labelOf(field),
          trailing: example[field],
          onSelect: () => {
            setMenu(false);
            place([chip(field)]);
            returnToLine();
          }
        }))}
      />
    </div>
  );
}
