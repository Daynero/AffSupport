import type { ReactNode } from 'react';

/**
 * A finding's report: the small part of markdown the `vady` function writes (headings, lists,
 * code, bold), drawn as elements. Everything else stays the text it is; nothing is HTML.
 */

type Block =
  | { kind: 'heading' | 'paragraph' | 'note'; text: string }
  | { kind: 'list'; items: string[] }
  | { kind: 'code'; lines: string[] };

export function reportBlocks(source: string): Block[] {
  const lines = source.split('\n');
  // The first heading repeats the dialog's own title, with the status as it was when written.
  if (lines[0]?.startsWith('# ')) lines.shift();
  const blocks: Block[] = [];
  let open: Block | null = null;
  let fenced: string[] | null = null;
  for (const line of lines) {
    if (line.startsWith('```')) {
      if (fenced) blocks.push({ kind: 'code', lines: fenced });
      fenced = fenced ? null : [];
      open = null;
    } else if (fenced) {
      fenced.push(line);
    } else if (line.startsWith('    ')) {
      if (open?.kind !== 'code') blocks.push((open = { kind: 'code', lines: [] }));
      open.lines.push(line.slice(4));
    } else if (line.startsWith('- ')) {
      if (open?.kind !== 'list') blocks.push((open = { kind: 'list', items: [] }));
      open.items.push(line.slice(2));
    } else {
      open = null;
      const heading = /^#{1,6}\s+(.*)$/u.exec(line);
      const note = /^_(.+)_$/u.exec(line);
      if (heading) blocks.push({ kind: 'heading', text: heading[1]! });
      else if (note) blocks.push({ kind: 'note', text: note[1]! });
      else if (line.trim()) blocks.push({ kind: 'paragraph', text: line });
    }
  }
  if (fenced) blocks.push({ kind: 'code', lines: fenced });
  return blocks;
}

function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/u).map((part, index) => {
    if (part.length > 4 && part.startsWith('**') && part.endsWith('**'))
      return <strong key={index}>{part.slice(2, -2)}</strong>;
    if (part.length > 2 && part.startsWith('`') && part.endsWith('`'))
      return <code key={index}>{part.slice(1, -1)}</code>;
    return part;
  });
}

export function VadyReport({ source }: { source: string }) {
  return (
    <div className="vady-report">
      {reportBlocks(source).map((block, index) => {
        if (block.kind === 'list')
          return (
            <ul key={index}>
              {block.items.map((item, at) => (
                <li key={at}>{inline(item)}</li>
              ))}
            </ul>
          );
        if (block.kind === 'code')
          return (
            <pre key={index}>
              <code>{block.lines.join('\n')}</code>
            </pre>
          );
        if (block.kind === 'heading') return <h5 key={index}>{inline(block.text)}</h5>;
        return (
          <p key={index} className={block.kind === 'note' ? 'vady-muted' : undefined}>
            {inline(block.text)}
          </p>
        );
      })}
    </div>
  );
}
