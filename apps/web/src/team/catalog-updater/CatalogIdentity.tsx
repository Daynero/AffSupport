import { useRef, useState } from 'react';
import { Download, ExternalLink, Settings2, Pencil } from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { Button, Popover } from '../../components/ui/index';
import { useI18n } from '../../i18n';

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
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen(value => !value)}
      >
        <span className="catalog-name-prefix">{parts[0]}</span>
        {parts[1] && <span className="catalog-name-suffix">{parts[1]}</span>}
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
