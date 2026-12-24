import { useLayoutEffect } from 'react';
import { LazySpaceFolderLayer } from './LazySpaceFolderLayer';
import {
  useSpaceFolderEntry,
  type SpaceFolderEntryInput,
  type SpaceFolderMenu
} from './useSpaceFolderEntry';

export interface SpaceFolderEntryProps extends SpaceFolderEntryInput {
  /** What the menu «Простір» may say of the folder now; nothing once this has gone. */
  onMenu: (menu: SpaceFolderMenu | undefined) => void;
}

/**
 * «Відкрити як папку» in a space, all of it but the rows of the menu: it draws nothing until there
 * is a window to draw, and tells the page around it what the menu may say.
 */
export function SpaceFolderEntry({ onMenu, ...input }: SpaceFolderEntryProps) {
  const { menu, layer } = useSpaceFolderEntry(input);
  // Before the paint: a space that was just left does not lend its rows to the next one.
  useLayoutEffect(() => onMenu(menu), [menu, onMenu]);
  useLayoutEffect(() => () => onMenu(undefined), [onMenu]);
  return layer && <LazySpaceFolderLayer {...layer} />;
}
