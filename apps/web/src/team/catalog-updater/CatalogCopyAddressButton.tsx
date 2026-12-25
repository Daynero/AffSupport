import { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import type { CatalogRegistryRow } from '../../api/team';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { useToasts } from '../../components/toast';
import { IconButton } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { copyCatalogAddress } from '../product-catalog/copyCatalogAddress';
import { useCatalogFeedSpace } from '../product-catalog/CatalogFeedAddress';

/** How long the tick stands after the address is in the clipboard. */
const COPIED_MS = 1_500;

/**
 * «Копіювати адресу» in the row (091): the address of a catalog is what a person takes from the
 * list most often (to paste into Meta), so it is one press away, not the tenth item of a menu.
 * The same copy and the same toasts as the menu's item.
 */
export function CatalogCopyAddressButton({
  row,
  teamId
}: {
  row: CatalogRegistryRow;
  teamId: string;
}) {
  const { t } = useI18n();
  const { push } = useToasts();
  const feed = useCatalogFeedSpace(teamId);
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    []
  );
  return (
    <IconButton
      variant="ghost"
      size="sm"
      data-catalog-copy-address
      disabled={!row.sheetUrl?.trim()}
      label={
        copied ? t('productCatalogLinkCopied') : t('productCatalogCopyLinkOf', { name: row.name })
      }
      // The tooltip is the action; the name it is for is in the accessible name.
      title={copied ? t('productCatalogLinkCopied') : t('productCatalogCopyLink')}
      onClick={() => {
        void copyCatalogAddress({ url: row.sheetUrl, feed }, { push, t }, 'row').then(done => {
          if (!done) return;
          setCopied(true);
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => setCopied(false), COPIED_MS);
        });
      }}
    >
      {copied ? (
        <Check size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
      ) : (
        <Copy size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
      )}
    </IconButton>
  );
}
