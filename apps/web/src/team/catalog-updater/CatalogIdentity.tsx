import { useId } from 'react';
import { Button } from '../../components/ui/index';

/** How much of the end of the stem always stays visible when the name has to be cut (091). */
export const CATALOG_NAME_TAIL = 14;

/**
 * A name cut in the middle: the head of the stem gives way with an ellipsis, its last
 * {@link CATALOG_NAME_TAIL} characters and the template's suffix («_v1_catalog») never do — five
 * catalogs of one video differ only at the end, and cutting there made them look the same. CSS
 * alone: three spans in a flex row, no measuring.
 */
export function CatalogNameText({ parts }: { parts: readonly string[] }) {
  const stem = parts[0] ?? '';
  const cut = stem.length > CATALOG_NAME_TAIL ? stem.length - CATALOG_NAME_TAIL : 0;
  return (
    <>
      {cut > 0 && <span className="catalog-name-head">{stem.slice(0, cut)}</span>}
      <span className="catalog-name-tail">{stem.slice(cut)}</span>
      {parts[1] && <span className="catalog-name-suffix">{parts[1]}</span>}
    </>
  );
}

/**
 * The name is the way to the catalog's card (091): one press, no menu of its own. While the
 * catalog is updating its card waits, and the button says so instead of opening.
 */
export function CatalogIdentity({
  name,
  parts,
  onConfigure,
  configureLocked
}: {
  name: string;
  parts: string[];
  onConfigure: () => void;
  /** Why the card cannot open now: the catalog is updating (072, П5). */
  configureLocked?: string;
}) {
  const reasonId = useId();
  return (
    <>
      <Button
        color="neutral"
        variant="ghost"
        size="sm"
        className="catalog-identity"
        aria-label={name}
        title={configureLocked ? `${name} · ${configureLocked}` : name}
        aria-haspopup="dialog"
        aria-disabled={configureLocked ? true : undefined}
        aria-describedby={configureLocked ? reasonId : undefined}
        onClick={() => {
          if (!configureLocked) onConfigure();
        }}
      >
        <CatalogNameText parts={parts} />
      </Button>
      {configureLocked && (
        <span id={reasonId} className="sr-only">
          {configureLocked}
        </span>
      )}
    </>
  );
}
