import { useLayoutEffect, useMemo } from 'react';
import { useI18n } from '../../i18n';
import { folderMenu, type SpaceFolderMenu } from './folder-menu';
import { LazySpaceFolderLayer } from './LazySpaceFolderLayer';
import { useSpaceFolderEntry, type SpaceFolderEntryInput } from './useSpaceFolderEntry';

export interface SpaceFolderEntryProps extends SpaceFolderEntryInput {
  /** What the header shows of the folder now; nothing once this has gone. */
  onMenu: (menu: SpaceFolderMenu | undefined) => void;
}

/**
 * «Відкрити як папку» in a space. It draws nothing until there is a window to draw; the rows of the
 * menu «Простір» and the number on it are handed to the header.
 */
export function SpaceFolderEntry({ onMenu, ...input }: SpaceFolderEntryProps) {
  const { t, language } = useI18n();
  const { offer, layer } = useSpaceFolderEntry(input);
  const menu = useMemo(() => folderMenu(offer, t, language), [language, offer, t]);
  // Before the paint: a space that was just left does not lend its rows to the next one.
  useLayoutEffect(() => onMenu(menu), [menu, onMenu]);
  useLayoutEffect(() => () => onMenu(undefined), [onMenu]);
  return layer && <LazySpaceFolderLayer {...layer} />;
}
