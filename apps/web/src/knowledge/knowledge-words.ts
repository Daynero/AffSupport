import type { Language } from '../i18n';
import { knowledgeNames } from './knowledge-names';

/** 094 — the words of the popover and the atlas; they come with the surface's own chunk. */
const en = {
  knowledgeOpenInAtlas: 'Open in the Atlas',
  knowledgeAllVideos: 'All {count} videos',
  knowledgeLessons: 'Videos step by step',
  knowledgeNearby: 'Nearby',
  knowledgeVideoMeta: 'Video {length}',
  knowledgePlay: 'Play: {title}',
  knowledgeOpenOnYouTube: 'Open on YouTube',
  knowledgeDontShow: 'Don’t show again',
  knowledgeSearch: 'Search the Atlas',
  knowledgeSearchClear: 'Clear search',
  knowledgeListFailed: 'The list of videos did not load.',
  knowledgeContents: 'Contents',
  knowledgeNewGroup: 'New',
  knowledgeNew: 'New video',
  knowledgeWatched: 'Watched',
  knowledgeWatchedCount: '{watched} of {total} watched',
  knowledgeNothingFound: 'Nothing found',
  knowledgeWhere: 'Where to find it',
  knowledgeGroupStart: 'Getting started',
  knowledgeGroupSpace: 'Space',
  knowledgeGroupLaunches: 'Launches and catalogs',
  knowledgeGroupStudio: 'Studio',
  knowledgeGroupTeam: 'Accounts and members',
  knowledgeGroupTools: 'Tools',
  knowledgeGroupHelp: 'When something is wrong',
  knowledgePlaceStartPath: 'Home',
  knowledgePlaceStartSummary:
    'Sign in with Google, then create a space or accept an invitation. The tools on Home work without a space too.',
  knowledgePlaceInstallPath: 'User menu → Soty updates',
  knowledgePlaceInstallSummary:
    'The Soty app processes videos on your computer. Install it once. “Start Soty when I sign in” is in My settings.',
  knowledgePlaceFinderPath: 'Finder → right-click a file → Soty',
  knowledgePlaceFinderSummary:
    'Mac only. Convert a picture; compress, trim or transcribe a video. The new file appears next to the original, which stays as it is.',
  knowledgePlacePowerPath: 'Top bar → Soty power limit',
  knowledgePlacePowerSummary:
    'How much of the computer Soty uses. Less keeps the computer responsive, more finishes work sooner.',
  knowledgePlaceSpaceStoragePath: 'Space → space status → Space storage',
  knowledgePlaceSpaceStorageSummary:
    'How much room is taken and what is heaviest. Move what you do not need to the trash, then empty it.',
  knowledgePlaceSpaceHistoryPath: 'Space → Space menu → Space history',
  knowledgePlaceSpaceHistorySummary: 'Who did what, and when. The owner and administrators see it.',
  knowledgePlaceTariffPath: 'Space → Space menu → Settings',
  knowledgePlaceTariffSummary: 'The space’s plan, its last day and the seats.',
  knowledgePlaceTariffSummaryWithCells:
    'The space’s plan, its last day and the seats. Cells pay for AI work: translation, auto inserts.',
  knowledgePlaceLandingEditorPath: 'Studio → Landing editor',
  knowledgePlaceLandingEditorSummary:
    'Texts, pictures and translation of a finished landing. Drop a ZIP or a folder, change it and export.',
  knowledgePlaceLandingOptimizerPath: 'Home → Landing Optimizer',
  knowledgePlaceLandingOptimizerSummary:
    'Makes a landing lighter. Drop a ZIP or a folder, compare before and after, save.',
  knowledgePlaceLandingPreviewPath: 'Home → Landing Preview',
  knowledgePlaceLandingPreviewSummary:
    'Every landing of a folder on one screen. Drop the folder and Soty finds them.',
  knowledgePlaceTwoFactorPath: 'Home → 2FA code',
  knowledgePlaceTwoFactorSummary:
    'A sign-in code without a saved account. Paste a key, an otpauth link or a QR.',
  knowledgePlaceTroublePath: 'Soty status at the top → Reconnect',
  knowledgePlaceTroubleSummary:
    'Start the Soty app and press “Reconnect”. If files do not upload to a space, turn off the VPN or the blocker.',
  knowledgePlaceSupportPath: 'User menu → Technical support',
  knowledgePlaceSupportSummary: 'Describe what happened and send it to us.',
  knowledgePlaceSpacePath: 'Space',
  knowledgePlaceSpaceSummary:
    'A space is a shared place to work: files, tasks, launches, Studio and accounts. The tabs at the top are its sections. The Space menu holds settings, catalogs and the trash.',
  knowledgePlaceSpaceFindPath: 'Space → Go to… (⌘K)',
  knowledgePlaceSpaceFindSummary:
    'Find anything in the space: a file, a folder, a task, a section or an action. Press ⌘K, type a few letters, Enter.',
  knowledgePlaceExplorerPath: 'Space → Explorer',
  knowledgePlaceExplorerSummary:
    'The space’s files. Drag videos here and they are in the space. Folders, search, grid or list, preview with Space.',
  knowledgePlaceExplorerActionsPath: 'Space → Explorer → selected files',
  knowledgePlaceExplorerActionsSummary:
    'Actions on several files: quick launch, processing, tags, links. Select files — the actions are at the bottom and on right-click.',
  knowledgePlaceExplorerTrashPath: 'Space → Space menu → Trash',
  knowledgePlaceExplorerTrashSummary:
    'Deleted files. Restore one with a click or delete it for good.',
  knowledgePlaceTasksPath: 'Space → Tasks',
  knowledgePlaceTasksSummary:
    'The space’s tasks. A name and Enter — the task is made. Assignee, date, files, status. The «Mine» filter shows only yours.',
  knowledgePlaceLaunchesPath: 'Space → Launches',
  knowledgePlaceLaunchesSummary:
    'Every launch of the space: drafts, ready, archived. «New launch» is full or quick. Each one’s state shows in its row.',
  knowledgePlaceLaunchEditorPath: 'Space → Launches → a launch',
  knowledgePlaceLaunchEditorSummary:
    'One launch: offer, ad account, creatives, budget. The «Result» tab shows what was made and where.',
  knowledgePlaceLaunchNamesPath: 'Space → Launches → Name templates',
  knowledgePlaceLaunchNamesSummary:
    'Name templates for campaigns and catalogs. Soty fills in the variables (date, offer) itself.',
  knowledgePlaceQuickLaunchPath: 'Explorer → selected videos → Quick launch',
  knowledgePlaceQuickLaunchSummary:
    'Several videos, several catalogs, one step. Pick the videos and the settings and start.',
  knowledgePlaceCatalogsPath: 'Space → Catalogs',
  knowledgePlaceCatalogsSummary:
    'Every catalog of the space: state, next update, schedule. A catalog’s card holds its settings. «Update» runs at once.',
  knowledgePlaceCatalogContentPath: 'Catalogs → a catalog → Change content',
  knowledgePlaceCatalogContentSummary:
    'Links, prices and texts — in one catalog or in several at once. Select the catalogs, pick an action and apply.',
  knowledgePlaceCatalogSwapPath: 'Catalogs → a catalog → Swap video',
  knowledgePlaceCatalogSwapSummary: 'Another video in a catalog without a new catalog.',
  knowledgePlaceStudioPath: 'Space → Studio',
  knowledgePlaceStudioSummary:
    'Editing from your own videos: auto inserts or replaced inserts. Finished videos wait on the shelf.',
  knowledgePlaceStudioInsertsPath: 'Studio → Auto inserts',
  knowledgePlaceStudioInsertsSummary:
    'A voiced video plus folders of inserts. Soty puts the inserts under the words. A clip changes with a click.',
  knowledgePlaceStudioReinsertPath: 'Studio → Replace inserts',
  knowledgePlaceStudioReinsertSummary:
    'A finished video with new inserts. Several variations at a time.',
  knowledgePlaceStudioExportPath: 'Studio → a montage → Export',
  knowledgePlaceStudioExportSummary:
    'Renders the variations: how many, and where — to the space or to this computer.',
  knowledgePlaceAccountsPath: 'Space → Accounts',
  knowledgePlaceAccountsSummary:
    'The space’s accounts and agents: tags, a 2FA code in one click, daily finances.',
  knowledgePlaceMembersPath: 'Space → Members',
  knowledgePlaceMembersSummary:
    'Who is in the space. Invite someone, change a role and permissions.',
  knowledgePlaceSettingsPath: 'Space → Space menu → Settings',
  knowledgePlaceSettingsSummary: 'The space’s rules: name, plan, tags, restitching, catalogs.',
  knowledgePlaceTranscriptionPath: 'Explorer → a video → Make text',
  knowledgePlaceTranscriptionSummary:
    'Text from a video. A click on a word jumps to it in the video. Export as a file.',
  knowledgePlaceCompressorPath: 'Home → Video compressor',
  knowledgePlaceCompressorSummary:
    'Compresses videos on this computer. Drop files in, pick the quality.',
  knowledgePlaceStitcherPath: 'Home → Video stitching',
  knowledgePlaceStitcherSummary: 'Adds a start or an end to a video without re-encoding.'
};

const uk: Record<keyof typeof en, string> = {
  knowledgeOpenInAtlas: 'Відкрити в Атласі',
  knowledgeAllVideos: 'Усі {count} відео',
  knowledgeLessons: 'Відео по кроках',
  knowledgeNearby: 'Поруч',
  knowledgeVideoMeta: 'Відео {length}',
  knowledgePlay: 'Відтворити: {title}',
  knowledgeOpenOnYouTube: 'Відкрити на YouTube',
  knowledgeDontShow: 'Більше не показувати',
  knowledgeSearch: 'Шукати в Атласі',
  knowledgeSearchClear: 'Очистити пошук',
  knowledgeListFailed: 'Не вдалося завантажити список відео.',
  knowledgeContents: 'Зміст',
  knowledgeNewGroup: 'Нове',
  knowledgeNew: 'Нове відео',
  knowledgeWatched: 'Переглянуто',
  knowledgeWatchedCount: '{watched} з {total} переглянуто',
  knowledgeNothingFound: 'Нічого не знайдено',
  knowledgeWhere: 'Де знайти',
  knowledgeGroupStart: 'Початок роботи',
  knowledgeGroupSpace: 'Простір',
  knowledgeGroupLaunches: 'Запуски й каталоги',
  knowledgeGroupStudio: 'Студія',
  knowledgeGroupTeam: 'Акаунти й учасники',
  knowledgeGroupTools: 'Інструменти',
  knowledgeGroupHelp: 'Коли щось не працює',
  knowledgePlaceStartPath: 'Головна',
  knowledgePlaceStartSummary:
    'Увійдіть через Google, створіть простір або прийміть запрошення. Інструменти на головній працюють і без простору.',
  knowledgePlaceInstallPath: 'Меню користувача → Оновлення Soty',
  knowledgePlaceInstallSummary:
    'Застосунок Soty обробляє відео на вашому комп’ютері. Встановіть його один раз. «Запускати Soty під час входу» — у «Моїх налаштуваннях».',
  knowledgePlaceFinderPath: 'Finder → правий клік на файлі → Soty',
  knowledgePlaceFinderSummary:
    'Лише на Mac. Картинку можна конвертувати, відео — стиснути, обрізати чи транскрибувати. Новий файл з’явиться поруч, оригінал не зміниться.',
  knowledgePlacePowerPath: 'Угорі → Ліміт потужності Soty',
  knowledgePlacePowerSummary:
    'Скільки сил комп’ютера бере Soty. Менше — комп’ютер вільніший, більше — робота швидша.',
  knowledgePlaceSpaceStoragePath: 'Простір → стан простору → Пам’ять простору',
  knowledgePlaceSpaceStorageSummary:
    'Скільки місця зайнято і що найважче. Зайве перенесіть у кошик, а потім очистьте його.',
  knowledgePlaceSpaceHistoryPath: 'Простір → меню «Простір» → Історія простору',
  knowledgePlaceSpaceHistorySummary:
    'Хто, що й коли зробив. Історію бачать власник і адміністратори.',
  knowledgePlaceTariffPath: 'Простір → меню «Простір» → Налаштування',
  knowledgePlaceTariffSummary: 'План простору, його останній день і місця для людей.',
  knowledgePlaceTariffSummaryWithCells:
    'План простору, його останній день і місця для людей. Чарунки йдуть на роботу ШІ: переклад, авто-вставки.',
  knowledgePlaceLandingEditorPath: 'Студія → Редактор лендінгів',
  knowledgePlaceLandingEditorSummary:
    'Тексти, картинки й переклад готового лендінгу. Перетягніть ZIP або папку, змініть і експортуйте.',
  knowledgePlaceLandingOptimizerPath: 'Головна → Оптимізатор лендінгів',
  knowledgePlaceLandingOptimizerSummary:
    'Зменшує вагу лендінгу. Перетягніть ZIP або папку, порівняйте «до» й «після», збережіть.',
  knowledgePlaceLandingPreviewPath: 'Головна → Перегляд лендінгів',
  knowledgePlaceLandingPreviewSummary:
    'Усі лендінги з папки на одному екрані. Перетягніть папку — Soty знайде їх сама.',
  knowledgePlaceTwoFactorPath: 'Головна → Код 2FA',
  knowledgePlaceTwoFactorSummary:
    'Код для входу без збереженого акаунта. Вставте ключ, посилання otpauth або QR.',
  knowledgePlaceTroublePath: 'Стан Soty вгорі → Перепідключити',
  knowledgePlaceTroubleSummary:
    'Запустіть застосунок Soty і натисніть «Перепідключити». Файли не вантажаться в простір — вимкніть VPN чи блокувальник.',
  knowledgePlaceSupportPath: 'Меню користувача → Техпідтримка',
  knowledgePlaceSupportSummary: 'Опишіть, що сталося, і надішліть нам.',
  knowledgePlaceSpacePath: 'Простір',
  knowledgePlaceSpaceSummary:
    'Простір — спільне місце для роботи: файли, завдання, запуски, Студія й акаунти. Вкладки вгорі — розділи. Меню «Простір» — налаштування, каталоги, кошик.',
  knowledgePlaceSpaceFindPath: 'Простір → Перейти до… (⌘K)',
  knowledgePlaceSpaceFindSummary:
    'Швидкий пошук усього в просторі: файл, папка, завдання, розділ чи дія. Натисніть ⌘K, введіть кілька літер, Enter.',
  knowledgePlaceExplorerPath: 'Простір → Провідник',
  knowledgePlaceExplorerSummary:
    'Файли простору. Перетягніть відео сюди, і вони в просторі. Папки, пошук, сітка або список, перегляд пробілом.',
  knowledgePlaceExplorerActionsPath: 'Простір → Провідник → виділені файли',
  knowledgePlaceExplorerActionsSummary:
    'Дії над кількома файлами: швидкий запуск, обробка, теги, посилання. Виділіть файли — дії внизу й у правому кліку.',
  knowledgePlaceExplorerTrashPath: 'Простір → меню «Простір» → Кошик',
  knowledgePlaceExplorerTrashSummary:
    'Видалені файли. Відновіть одним кліком або видаліть назавжди.',
  knowledgePlaceTasksPath: 'Простір → Завдання',
  knowledgePlaceTasksSummary:
    'Завдання простору. Назва й Enter — завдання створено. Виконавець, дата, файли, статус. Фільтр «Мої» — лише ваші.',
  knowledgePlaceLaunchesPath: 'Простір → Запуски',
  knowledgePlaceLaunchesSummary:
    'Усі запуски простору: чернетки, готові, архів. «Новий запуск» — повний або швидкий. Стан кожного видно в рядку.',
  knowledgePlaceLaunchEditorPath: 'Простір → Запуски → запуск',
  knowledgePlaceLaunchEditorSummary:
    'Один запуск: офер, РК, креативи, бюджет. Вкладка «Результат» — що створено й де.',
  knowledgePlaceLaunchNamesPath: 'Простір → Запуски → Шаблони назв',
  knowledgePlaceLaunchNamesSummary:
    'Шаблони назв кампаній і каталогів. Змінні (дата, офер) Soty підставить сама.',
  knowledgePlaceQuickLaunchPath: 'Провідник → виділені відео → Швидкий запуск',
  knowledgePlaceQuickLaunchSummary:
    'Кілька відео — кілька каталогів за один крок. Оберіть відео, налаштування й почніть.',
  knowledgePlaceCatalogsPath: 'Простір → Каталоги',
  knowledgePlaceCatalogsSummary:
    'Усі каталоги простору: стан, наступне оновлення, розклад. Картка каталогу — налаштування одного. «Оновити» — одразу.',
  knowledgePlaceCatalogContentPath: 'Каталоги → каталог → Змінити вміст',
  knowledgePlaceCatalogContentSummary:
    'Посилання, ціни й тексти — в одному каталозі чи в кількох одразу. Виділіть каталоги, оберіть дію й застосуйте.',
  knowledgePlaceCatalogSwapPath: 'Каталоги → каталог → Підмінити відео',
  knowledgePlaceCatalogSwapSummary: 'Інше відео в каталозі без нового каталогу.',
  knowledgePlaceStudioPath: 'Простір → Студія',
  knowledgePlaceStudioSummary:
    'Монтаж із ваших відео: авто-вставки або заміна вставок. Готові ролики — на полиці.',
  knowledgePlaceStudioInsertsPath: 'Студія → Авто-вставки',
  knowledgePlaceStudioInsertsSummary:
    'Відео з голосом + папки вставок. Soty ставить вставки під слова. Кліп можна замінити кліком.',
  knowledgePlaceStudioReinsertPath: 'Студія → Замінити вставки',
  knowledgePlaceStudioReinsertSummary: 'Готовий ролик — нові вставки. Кілька варіацій за раз.',
  knowledgePlaceStudioExportPath: 'Студія → монтаж → Експорт',
  knowledgePlaceStudioExportSummary:
    "Рендер варіацій: скільки, куди — у простір чи на цей комп'ютер.",
  knowledgePlaceAccountsPath: 'Простір → Акаунти',
  knowledgePlaceAccountsSummary:
    'Акаунти й агенти простору: теги, код 2FA одним кліком, щоденні фінанси.',
  knowledgePlaceMembersPath: 'Простір → Учасники',
  knowledgePlaceMembersSummary: 'Хто в просторі. Запросіть людину, змініть роль і дозволи.',
  knowledgePlaceSettingsPath: 'Простір → меню «Простір» → Налаштування',
  knowledgePlaceSettingsSummary: 'Правила простору: назва, тариф, теги, перезашивка, каталоги.',
  knowledgePlaceTranscriptionPath: 'Провідник → відео → Зробити текст',
  knowledgePlaceTranscriptionSummary:
    'Текст із відео. Клік на слово — перехід у відео. Експорт у файл.',
  knowledgePlaceCompressorPath: 'Головна → Відеокомпресор',
  knowledgePlaceCompressorSummary:
    "Стискає відео на цьому комп'ютері. Перетягніть файли, оберіть якість.",
  knowledgePlaceStitcherPath: 'Головна → Зашивка відео',
  knowledgePlaceStitcherSummary: 'Додає початок чи кінець до відео без перестиснення.'
};

export const knowledgeWords = {
  en: { ...knowledgeNames.en, ...en },
  uk: { ...knowledgeNames.uk, ...uk }
} satisfies Record<Language, object>;

export type KnowledgeWord = keyof typeof knowledgeWords.en;
