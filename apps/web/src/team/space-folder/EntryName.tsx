import { FileName } from '../../components/ui/index';

/** The end of a copy's name: who changed it and when, in brackets, with the extension. */
const COPY = /^(.+ )(\([^()]+\)(?:\.[^.\s]+)?)$/u;

/**
 * A file's name on one line. A copy that lies beside its file is told by its brackets, so they
 * stay whole and the name before them gives way.
 */
export function EntryName({ name }: { name: string }) {
  const [, own, by] = COPY.exec(name) ?? [];
  if (!own || !by) return <FileName name={name} />;
  return (
    <span className="file-name" title={name}>
      <span className="file-name-head">{own}</span>
      <span className="file-name-tail">{by}</span>
    </span>
  );
}
