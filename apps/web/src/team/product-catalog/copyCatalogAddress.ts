import type { ToastContextValue } from '../../components/toast';
import type { useI18n } from '../../i18n';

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
  }
): Promise<boolean> {
  if (!address.url.trim()) {
    say.push({ tone: 'error', text: say.t('teamToastLinkCopyFailed') });
    return false;
  }
  try {
    await navigator.clipboard.writeText(address.url);
    say.push({
      tone: 'success',
      text: say.t(address.feed ? 'catalogFeedCopied' : 'productCatalogLinkCopied')
    });
    return true;
  } catch {
    say.push({ tone: 'error', text: say.t('teamToastLinkCopyFailed') });
    return false;
  }
}
