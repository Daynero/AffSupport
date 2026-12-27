import { useCallback } from 'react';
import { useCellsKnown } from '../credits/access';
import { translate, useI18n, type Language, type TranslationKey } from '../i18n';

/**
 * 094 — the places' names and the pin's words, and how the guide's words are read.
 *
 * Not in the site's locale files: every reader downloads those before the first screen, and
 * these come with the pins, the atlas or the owner's panel. What the menu, the palette and the
 * account page say of the guide (`knowledgeAtlas…`, `knowledgeGuides…`) stays there.
 */
const en = {
  knowledgePinNew: 'New here · {length}',
  knowledgePinNewShort: 'New here',
  knowledgeMarkLabel: 'Video hint: {place}',
  knowledgePlaceStart: 'First steps',
  knowledgePlaceInstall: 'Install and update',
  knowledgePlaceFinder: 'Soty in Finder',
  knowledgePlacePower: 'Power',
  knowledgePlaceSpaceStorage: 'Space storage',
  knowledgePlaceSpaceHistory: 'Space history',
  knowledgePlaceTariff: 'Plan',
  knowledgePlaceTariffWithCells: 'Plan and cells',
  knowledgePlaceLandingEditor: 'Landing editor',
  knowledgePlaceLandingOptimizer: 'Landing Optimizer',
  knowledgePlaceLandingPreview: 'Landing Preview',
  knowledgePlaceTwoFactor: '2FA code',
  knowledgePlaceTrouble: 'Soty does not respond',
  knowledgePlaceSupport: 'Technical support',
  knowledgePlaceSpace: 'Space',
  knowledgePlaceSpaceFind: 'Go to… (⌘K)',
  knowledgePlaceExplorer: 'Explorer',
  knowledgePlaceExplorerActions: 'File actions',
  knowledgePlaceExplorerTrash: 'Trash',
  knowledgePlaceTasks: 'Tasks',
  knowledgePlaceLaunches: 'Launches',
  knowledgePlaceLaunchEditor: 'Launch window',
  knowledgePlaceLaunchNames: 'Name templates',
  knowledgePlaceQuickLaunch: 'Quick launch',
  knowledgePlaceCatalogs: 'Catalogs',
  knowledgePlaceCatalogContent: 'Change content',
  knowledgePlaceCatalogSwap: 'Swap a video',
  knowledgePlaceStudio: 'Studio',
  knowledgePlaceStudioInserts: 'Auto inserts',
  knowledgePlaceStudioReinsert: 'Replace inserts',
  knowledgePlaceStudioExport: 'Export',
  knowledgePlaceAccounts: 'Accounts',
  knowledgePlaceMembers: 'Members',
  knowledgePlaceSettings: 'Space settings',
  knowledgePlaceTranscription: 'Transcription',
  knowledgePlaceCompressor: 'Video compressor',
  knowledgePlaceStitcher: 'Video stitching'
};

const uk: Record<keyof typeof en, string> = {
  knowledgePinNew: 'Нове тут · {length}',
  knowledgePinNewShort: 'Нове тут',
  knowledgeMarkLabel: 'Відеопідказка: {place}',
  knowledgePlaceStart: 'Перші кроки',
  knowledgePlaceInstall: 'Встановлення й оновлення',
  knowledgePlaceFinder: 'Soty у Finder',
  knowledgePlacePower: 'Потужність',
  knowledgePlaceSpaceStorage: 'Пам’ять простору',
  knowledgePlaceSpaceHistory: 'Історія простору',
  knowledgePlaceTariff: 'Тариф',
  knowledgePlaceTariffWithCells: 'Тариф і чарунки',
  knowledgePlaceLandingEditor: 'Редактор лендінгів',
  knowledgePlaceLandingOptimizer: 'Оптимізатор лендінгів',
  knowledgePlaceLandingPreview: 'Перегляд лендінгів',
  knowledgePlaceTwoFactor: 'Код 2FA',
  knowledgePlaceTrouble: 'Soty не відповідає',
  knowledgePlaceSupport: 'Техпідтримка',
  knowledgePlaceSpace: 'Простір',
  knowledgePlaceSpaceFind: 'Перейти до… (⌘K)',
  knowledgePlaceExplorer: 'Провідник',
  knowledgePlaceExplorerActions: 'Дії над файлами',
  knowledgePlaceExplorerTrash: 'Кошик',
  knowledgePlaceTasks: 'Завдання',
  knowledgePlaceLaunches: 'Запуски',
  knowledgePlaceLaunchEditor: 'Вікно запуску',
  knowledgePlaceLaunchNames: 'Шаблони назв',
  knowledgePlaceQuickLaunch: 'Швидкий запуск',
  knowledgePlaceCatalogs: 'Каталоги',
  knowledgePlaceCatalogContent: 'Змінити вміст',
  knowledgePlaceCatalogSwap: 'Підмінити відео',
  knowledgePlaceStudio: 'Студія',
  knowledgePlaceStudioInserts: 'Авто-вставки',
  knowledgePlaceStudioReinsert: 'Замінити вставки',
  knowledgePlaceStudioExport: 'Експорт',
  knowledgePlaceAccounts: 'Акаунти',
  knowledgePlaceMembers: 'Учасники',
  knowledgePlaceSettings: 'Налаштування простору',
  knowledgePlaceTranscription: 'Транскрибація',
  knowledgePlaceCompressor: 'Відеокомпресор',
  knowledgePlaceStitcher: 'Зашивка відео'
};

export const knowledgeNames = { en, uk };

type Values = Record<string, string | number>;

/**
 * `t` of the site, which also knows the words given here. A word that names чарунки has the key
 * `…WithCells` beside the plain one, and is read only by a person who is shown them.
 */
export function useWords<Key extends string>(
  words: Record<Language, Record<Key, string>>
): { t: (key: Key | TranslationKey, values?: Values) => string; language: Language } {
  const { language } = useI18n();
  const cells = useCellsKnown();
  const t = useCallback(
    (key: Key | TranslationKey, values: Values = {}) => {
      const table: Partial<Record<string, string>> = words[language];
      const own = (cells ? table[`${key}WithCells`] : undefined) ?? table[key];
      if (own === undefined) return translate(language, key as TranslationKey, values);
      return Object.entries(values).reduce(
        (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
        own
      );
    },
    [language, words, cells]
  );
  return { t, language };
}

export type KnowledgeName = keyof typeof en;

/** The name of a place, by the key it has in `KNOWLEDGE_PLACES`. */
export const placeNameKey = (labelKey: string) => labelKey as KnowledgeName;
