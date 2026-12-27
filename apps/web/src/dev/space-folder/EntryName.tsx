import { FileName } from '../../components/ui/index';

/** The end of a copy's name: who changed it and when, in brackets, with the extension. */
const COPY = /^(.+ )(\([^()]+\)(?:\.[^.\s]+)?)$/u;

/**
 * A file's name on one line. A copy that lies beside its file is told by its brackets, so they
 * stay whole and the name before them gives way; `wrap` puts them on a line of their own where
 * there is no room for both.
 */
export function EntryName({ name, wrap = false }: { name: string; wrap?: boolean }) {
  const [, own, by] = COPY.exec(name) ?? [];
  if (!own || !by) return <FileName name={name} />;
  return (
    <span className="file-name sf-copy" data-wrap={wrap || undefined} title={name}>
      <span className="file-name-head">{own}</span>
      <span className="file-name-tail">{by}</span>
    </span>
  );
}
