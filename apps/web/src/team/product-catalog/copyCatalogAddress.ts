import type { ToastContextValue } from '../../components/toast';
import type { useI18n } from '../../i18n';
import { noteCatalogUi, type CatalogUiSource } from '../catalog-updater/analytics';

/**
 * Copies a catalog's address — what a person pastes into Meta — and says so (091). The one
 * place both the row's «Копіювати адресу» button and the file menu's item go through, so the two
 * cannot drift into different answers. Resolves to whether the address reached the clipboard.
 */
export async function copyCatalogAddress(
  address: { url: string; feed: boolean },
  say: {
    push: ToastContextValue['push'];
    t: ReturnType<typeof useI18n>['t'];
  },
  /** Where the copy was pressed; counted when given. The address itself is never counted. */
  source?: CatalogUiSource
): Promise<boolean> {
  const note = (failure?: 'UNKNOWN') => {
    if (source) noteCatalogUi('copy_link', { source }, failure);
  };
  if (!address.url.trim()) {
    say.push({ tone: 'error', text: say.t('teamToastLinkCopyFailed') });
    note('UNKNOWN');
    return false;
  }
  try {
    await navigator.clipboard.writeText(address.url);
    say.push({
      tone: 'success',
      text: say.t(address.feed ? 'catalogFeedCopied' : 'productCatalogLinkCopied')
    });
    note();
    return true;
  } catch {
    note('UNKNOWN');
    say.push({ tone: 'error', text: say.t('teamToastLinkCopyFailed') });
    return false;
  }
}
