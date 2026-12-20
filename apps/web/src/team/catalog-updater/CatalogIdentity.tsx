import { useRef, useState } from 'react';
import { Download, ExternalLink, Settings2, Pencil } from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { Button, Popover } from '../../components/ui/index';
import { useI18n } from '../../i18n';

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

/** Full identity is available before a mutation, including keyboard and touch. */
export function CatalogIdentity({
  name,
  parts,
  context,
  sheetUrl,
  onConfigure,
  configureLocked,
  onRename,
  previousNames = []
}: {
  name: string;
  parts: string[];
  context: string;
  sheetUrl: string;
  onConfigure: () => void;
  /** Why the settings cannot open now: the catalog is updating (072, П5). */
  configureLocked?: string;
  onRename?: () => void;
  previousNames?: string[];
}) {
  const { t } = useI18n();
  const feed = !/^https:\/\/docs\.google\.com\//u.test(sheetUrl);
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      {/* The name is the way to everything about the catalog: the inventory's button, worded
          by the name (070, T056). */}
      <Button
        color="neutral"
        variant="ghost"
        size="sm"
        className="catalog-identity"
        ref={anchor}
        aria-label={name}
        title={name}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen(value => !value)}
      >
        <CatalogNameText parts={parts} />
      </Button>
      <Popover
        anchor={anchor}
        open={open}
        onClose={() => setOpen(false)}
        label={name}
        frequent
        placement="bottom-start"
        className="catalog-identity-popover"
      >
        <div className="catalog-identity-heading">
          <strong>{name}</strong>
          <small>{context}</small>
          {previousNames.length > 0 && (
            <small>{t('launchCatalogRenameAliases', { names: previousNames.join(' · ') })}</small>
          )}
        </div>
        <div className="catalog-identity-actions">
          {/* A feed (an R2 space's catalog) is a CSV file: a browser has no way to open it, only
              to save it, so it says so (owner, 2026-12-05). A Google sheet still opens. */}
          <a
            className="catalog-identity-action"
            href={sheetUrl}
            target="_blank"
            rel="noopener noreferrer"
            {...(feed ? { download: '' } : {})}
          >
            {feed ? (
              <Download size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            ) : (
              <ExternalLink size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            )}
            <span>{t(feed ? 'catalogIconsDownloadSheet' : 'catalogIconsOpenSheet')}</span>
          </a>
          {onRename && (
            <Button
              className="catalog-identity-action"
              size="sm"
              variant="ghost"
              onClick={() => {
                setOpen(false);
                onRename();
              }}
            >
              <Pencil size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
              <span>{t('teamFileRename')}</span>
            </Button>
          )}
          <Button
            className="catalog-identity-action"
            size="sm"
            variant="ghost"
            disabled={Boolean(configureLocked)}
            title={configureLocked}
            onClick={() => {
              setOpen(false);
              onConfigure();
            }}
          >
            <Settings2 size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            <span>{t('catalogUpdaterConfigure')}</span>
          </Button>
        </div>
      </Popover>
    </>
  );
}
