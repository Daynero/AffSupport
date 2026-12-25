/**
 * A name cut in the middle, the way the manager's row cuts a catalog's (091): the head gives way
 * with an ellipsis, the end stays — the catalogs of one video differ only in «_vN_catalog», its
 * versions only in «(8).mp4», and three rows of a queue cut at the end read as one name three
 * times. CSS alone, no measuring: the parts are inline text one after another, so the name reads
 * whole. A row of a queue takes no hint — it opened over the next row.
 */
import type { ReactNode } from 'react';
import { splitName } from '../../../lib/fileName';
import { CatalogNameText } from '../CatalogIdentity';
import { catalogNameParts } from '../catalogRowState';

interface CutNameProps {
  name: string;
  heading?: boolean;
  /** The whole name on hover. Off in a queue's row. */
  hint?: boolean;
}

function CutName({ name, heading, hint = true, children }: CutNameProps & { children: ReactNode }) {
  const Tag = heading ? 'h3' : 'span';
  return (
    <Tag className="catalog-reinsert-cut-name" title={hint ? name : undefined}>
      {children}
    </Tag>
  );
}

/**
 * A catalog's name: the end of the stem and the template's suffix stay. In a queue's row, beside
 * a badge, the end is the stem's last word alone — the manager's fourteen characters and the
 * suffix are wider than the room the badge leaves, and ran under it.
 */
export function CatalogName({ compact, ...props }: CutNameProps & { compact?: boolean }) {
  const parts = catalogNameParts(props.name);
  if (!compact)
    return (
      <CutName {...props}>
        <CatalogNameText parts={parts} />
      </CutName>
    );
  const { head, tail } = splitName(parts[0]);
  return (
    <CutName {...props}>
      {head && <span className="catalog-name-head">{head}</span>}
      <span className="catalog-name-tail">{tail}</span>
      {parts[1] && <span className="catalog-name-suffix">{parts[1]}</span>}
    </CutName>
  );
}

/** A video's name: its last word and the extension stay. */
export function VideoName(props: CutNameProps) {
  const { head, tail } = splitName(props.name);
  return (
    <CutName {...props}>
      {head && <span className="catalog-name-head">{head}</span>}
      <span className="catalog-name-tail">{tail}</span>
    </CutName>
  );
}
