import { SPACE_FOLDER_GIGABYTE } from '@video-compressor/shared';
import { useMemo } from 'react';
import { fileCountKey, pluralCategory, useI18n } from '../../i18n';
import { translateFolder, type FolderKey } from './folder-copy';

/** Numbers and counted phrases as the folder's window writes them. */
export function useFolderWords() {
  const { language } = useI18n();
  return useMemo(() => {
    const t = (key: FolderKey, values?: Record<string, string | number>) =>
      translateFolder(language, key, values);
    /** Of three forms, the one the number asks for. */
    const form = (
      count: number,
      [single, few, many]: readonly [FolderKey, FolderKey, FolderKey]
    ) => {
      const category = pluralCategory(language, count);
      return category === 'one' ? single : category === 'few' ? few : many;
    };
    const tenths = new Intl.NumberFormat(language, { maximumFractionDigits: 1 });
    const round = new Intl.NumberFormat(language, { maximumFractionDigits: 0 });
    const one = (count: number) => pluralCategory(language, count) === 'one';
    const files = (count: number) => t(fileCountKey(language, count), { count });
    return {
      t,
      files,
      one,
      whole: (value: number) => round.format(value),
      /** Bytes as gigabytes: tenths matter while the number is small. */
      gb: (bytes: number) => {
        const value = bytes / SPACE_FOLDER_GIGABYTE;
        return (value >= 20 ? round : tenths).format(value);
      },
      /** What stands in the way, and how many files wait for it. */
      waiting: (why: string, count: number) =>
        count
          ? t(one(count) ? 'teamSpaceFolderWaitingOne' : 'teamSpaceFolderWaitingMany', {
              why,
              files: files(count)
            })
          : why,
      catalogs: (count: number) =>
        t(
          form(count, [
            'teamSpaceFolderCatalogsOne',
            'teamSpaceFolderCatalogsFew',
            'teamSpaceFolderCatalogsMany'
          ]),
          { count }
        ),
      gone: (folder: string, count: number) =>
        t(
          form(count, [
            'teamSpaceFolderGoneOne',
            'teamSpaceFolderGoneFew',
            'teamSpaceFolderGoneMany'
          ]),
          { folder, files: files(count) }
        ),
      date: (at: number) =>
        new Intl.DateTimeFormat(language, { day: 'numeric', month: 'long' }).format(at)
    };
  }, [language]);
}
export type FolderWords = ReturnType<typeof useFolderWords>;
