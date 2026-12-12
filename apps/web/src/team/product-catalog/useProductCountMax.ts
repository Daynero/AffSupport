import { isR2Space } from '../../api/space-storage';
import { useI18n } from '../../i18n';
import { useOptionalTeam } from '../TeamContext';
import { productCountMaxFor } from './limits';

/** The most products a catalog of this space holds: 400 in a Google Drive space, 2 500 in R2. */
export const productCountMaxOf = (teamId: string | null | undefined): number =>
  productCountMaxFor(Boolean(teamId && isR2Space(teamId)));

/**
 * The cap of the space the page is in (or of `teamId`), and the number as a person reads it in
 * the page's language («2 500», "2,500") for the texts that say it.
 */
export function useProductCountMax(teamId?: string | null): { max: number; text: string } {
  const active = useOptionalTeam()?.activeTeamId;
  const { language } = useI18n();
  const max = productCountMaxOf(teamId ?? active);
  return { max, text: new Intl.NumberFormat(language === 'uk' ? 'uk-UA' : 'en-US').format(max) };
}
