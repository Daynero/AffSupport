import { SETTINGS_PAGES } from '../model';
import type { SettingsPageId } from '../model';

/** Page names by id, from the model's own list. */
export const SETTINGS_TITLES: Record<SettingsPageId, string> = Object.fromEntries(
  SETTINGS_PAGES.map(page => [page.id, page.label])
) as Record<SettingsPageId, string>;
