/**
 * Facts the Telegram support bot may answer with. The source of truth is the product's own
 * interface copy (apps/web/src/locales/uk.ts and en.ts): every entry names the keys its facts
 * come from, and tests/support-bot-knowledge.test.ts checks that each «…» quote in `uk` and each
 * “…” quote in `en` is a substring of one of those keys' values.
 */
export interface KnowledgeEntry {
  id: string;
  asks: string[];
  uk: string;
  en: string;
  keys: string[];
}

export const KNOWLEDGE: readonly KnowledgeEntry[] = [
  {
    id: 'install-mac',
    asks: ['Як встановити Soty на Mac?', 'Де скачати програму для макбука?'],
    uk: 'Відкрийте https://soty.pp.ua/install і натисніть «Завантажити для Mac». Далі перетягніть Soty у папку «Програми» й відкрийте звідти. Якщо macOS запитає, натисніть «Відкрити».',
    en: 'Open https://soty.pp.ua/install and click “Download for Mac”. Then drag Soty into the Applications folder and open it from there. If macOS asks, click “Open”.',
    keys: ['installDownloadMac', 'install2', 'install3']
  },
  {
    id: 'install-mac-chip',
    asks: ['Яку версію для Mac качати, Apple чи Intel?', 'У мене старий макбук на Intel'],
    uk: 'Для комп’ютерів на M1 і новіших обирайте «Mac із чипом Apple», для старіших на Intel «Mac з Intel».',
    en: 'For M1 and newer pick “Mac with Apple chip”, for older Intel computers pick “Mac with Intel”.',
    keys: ['installMacApple', 'installMacIntel']
  },
  {
    id: 'install-windows',
    asks: ['Як встановити Soty на Windows?', 'Де скачати програму для віндовс?'],
    uk: 'Відкрийте https://soty.pp.ua/install, натисніть «Завантажити для Windows» і запустіть файл. Якщо з’явиться синє вікно, натисніть «Докладніше», потім «Виконати в будь-якому разі».',
    en: 'Open https://soty.pp.ua/install, click “Download for Windows” and run the file. If a blue window appears, click “More info”, then “Run anyway”.',
    keys: ['installDownloadWindows', 'installWindowsStep1', 'installWindowsStep2']
  },
  {
    id: 'windows-warning',
    asks: ['Система Windows захистила ваш ПК', 'Windows пише невідомий видавець, це вірус?'],
    uk: 'Soty для Windows поки не має підпису видавця, тому таке попередження очікуване. Натисніть «Докладніше», потім «Виконати в будь-якому разі», а на запит дозволу з «Невідомий видавець» натисніть «Так».',
    en: 'Soty for Windows has no publisher signature yet, so this warning is expected. Click “More info”, then “Run anyway”, and on the “Unknown publisher” prompt click “Yes”.',
    keys: [
      'installWindowsStep1',
      'installWindowsStep2',
      'installWindowsStep3',
      'installWindowsIntro'
    ]
  },
  {
    id: 'agent-not-connected',
    asks: [
      'Програма не підключається',
      'Soty на цьому комп’ютері не відповідає',
      'Сайт не бачить застосунок'
    ],
    uk: 'Запустіть застосунок Soty на цьому комп’ютері й поверніться на сторінку. Якщо зв’язок не відновився, натисніть «Підключитися знову».',
    en: 'Start the Soty app on this computer and go back to the page. If it still does not connect, click “Reconnect”.',
    keys: ['linkConnectSotyBody', 'reconnect']
  },
  {
    id: 'browser-blocks-agent',
    asks: ['Браузер блокує з’єднання з Soty', 'Програма запущена, а браузер її не бачить'],
    uk: 'Якщо бачите «Браузер блокує з’єднання з Soty», цей браузер не дає сайту дістатися до програми. Відкрийте сторінку всередині Soty: інструменти працюють там.',
    en: 'If you see “The browser is blocking the connection to Soty”, this browser does not let the site reach the app. Open the page inside Soty: the tools work there.',
    keys: ['linkBrowserBlocked', 'linkBrowserBlockedBody']
  },
  {
    id: 'agent-required',
    asks: ['Soty не запущений на цьому компʼютері', 'Чому не можна обробити файл у просторі?'],
    uk: 'Обробку файлів робить програма Soty на комп’ютері. Встановіть і запустіть її, тоді повторіть дію.',
    en: 'Files are processed by the Soty app on your computer. Install and start it, then try again.',
    keys: ['teamErrorAgentRequired', 'agentLockDialogBody']
  },
  {
    id: 'update-app',
    asks: ['Як оновити Soty?', 'Потрібно оновити Soty', 'Де перевірити оновлення?'],
    uk: 'Запустіть Soty, відкрийте меню користувача й виберіть «Оновлення Soty», далі «Перевірити оновлення». Оновлення можна встановити після завершення поточних задач.',
    en: 'Start Soty, open the user menu, choose “Soty updates”, then “Check for updates”. The update can be installed after your current tasks finish.',
    keys: ['appUpdateMenu', 'appUpdateCheckAgain', 'appUpdateConsent']
  },
  {
    id: 'update-fails',
    asks: [
      'Оновлення не встановлюється',
      'Не вдалося завантажити оновлення',
      'Оновлення не працює на Mac'
    ],
    uk: 'Перевірте інтернет і вільне місце. На Mac Soty має лежати в «Програми» й відкриватися звідти. Якщо не допомогло, скачайте інсталятор на https://soty.pp.ua/install і встановіть нову версію.',
    en: 'Check the internet connection and free space. On a Mac, Soty must be in Applications and opened from there. If that does not help, download the installer at https://soty.pp.ua/install and install the new version.',
    keys: ['appUpdateMoveToApplications', 'appUpdateDownloadFailed', 'appUpdateDiskFull']
  },
  {
    id: 'media-engine-unavailable',
    asks: ['Медіарушій Soty недоступний', 'Антивірус блокує Soty'],
    uk: 'Перевірте, чи захист системи або антивірус не заблокував Soty. Дозвольте його й перезапустіть Soty.',
    en: 'Check whether system protection or antivirus blocked Soty. Allow it and restart Soty.',
    keys: ['engineUnavailable']
  },
  {
    id: 'start-at-sign-in',
    asks: ['Як зробити, щоб Soty запускався сам?', 'Автозапуск програми'],
    uk: 'Відкрийте «Мої налаштування» і в блоці про цей комп’ютер увімкніть «Запускати Soty під час входу».',
    en: 'Open “My settings” and, in the section about this computer, turn on “Start Soty when I sign in”.',
    keys: ['accountTitle', 'accountStartAtSignIn', 'accountLocalAppTitle']
  },
  {
    id: 'compress-video',
    asks: ['Як стиснути відео?', 'Відео завелике, треба зменшити'],
    uk: 'Відкрийте «Відеокомпресор», перетягніть відео й натисніть «Стиснути». Потрібна програма Soty: відео обробляється на вашому комп’ютері.',
    en: 'Open “Video Compressor”, drop your videos and click “Compress”. You need the Soty app: the video is processed on your computer.',
    keys: ['videoCompressor', 'compressOne', 'videoCompressorCaption', 'localAppDialogBody']
  },
  {
    id: 'video-formats',
    asks: [
      'Які формати відео підтримуються?',
      'Формат відео не підтримується',
      'Чи можна конвертувати MOV?'
    ],
    uk: 'Компресор приймає «MP4, MOV, M4V, MKV, WebM, AVI, MPEG, MTS». Якщо бачите «Формат відео не підтримується», цей файл не з тих.',
    en: 'The compressor accepts “MP4, MOV, M4V, MKV, WebM, AVI, MPEG, MTS”. If you see “Unsupported video format”, the file is not one of these.',
    keys: ['dropFormats', 'unsupportedFormat']
  },
  {
    id: 'compression-failed',
    asks: [
      'Медіарушій зупинився з помилкою',
      'Стискання не вдалося',
      'Готовий файл не пройшов перевірку',
      'Недостатньо вільного місця'
    ],
    uk: 'Спробуйте повторити. Якщо помилка повертається, перезапустіть Soty й перевірте, чи є вільне місце на диску та чи оригінал відкривається.',
    en: 'Try again. If the error comes back, restart Soty and check that the disk has free space and the original file opens.',
    keys: ['compressFailedEngine', 'compressFailedValidation', 'errorDiskFull']
  },
  {
    id: 'transcribe',
    asks: ['Як зробити текст із відео?', 'Транскрибація аудіо', 'Як отримати субтитри?'],
    uk: 'Відкрийте «Транскрибація», перетягніть аудіо чи відео й натисніть «Транскрибувати». У просторі виберіть відео й «Зробити текст». Експорт: текст або субтитри SRT і VTT.',
    en: 'Open “Transcription”, drop audio or video and click “Transcribe”. In a space, pick a video and “Transcribe”. You can export text or SRT and VTT subtitles.',
    keys: [
      'transcription',
      'transcriptionStart',
      'materialActionTranscribe',
      'transcriptionExportSrt',
      'transcriptionExportVtt'
    ]
  },
  {
    id: 'transcription-model',
    asks: [
      'Просить завантажити локальну модель',
      'Чи відправляються мої файли кудись при транскрибації?'
    ],
    uk: 'Транскрибація працює на вашому комп’ютері, тому один раз завантажується модель. Далі вона лежить локально, а медіа й текст не залишають ваш пристрій.',
    en: 'Transcription runs on your computer, so a model is downloaded once. After that it stays local, and your media and text do not leave the device.',
    keys: ['transcriptionModelBody', 'transcriptionConfirmBody']
  },
  {
    id: 'stitcher',
    asks: ['Як замінити заставку у відео?', 'Що таке зашивка й перезашивка?'],
    uk: 'Це «Зашивка відео»: «Зашити» додає заставку, «Перезашити» замінює знайдені, «Прибрати зашивку» знімає їх. Підходять MP4 та MOV з відео H.264.',
    en: 'That is the “Video Stitcher”: “Stitch” adds a screen, “Re-stitch” replaces the found ones, “Remove the stitching” takes them off. MP4 and MOV with H.264 video work.',
    keys: [
      'videoStitcher',
      'stitcherOpStitch',
      'stitcherOpRestitch',
      'stitcherOpUnstitch',
      'stitcherDropFormats'
    ]
  },
  {
    id: 'landing-optimizer',
    asks: ['Як стиснути лендінг?', 'Зменшити картинки й відео в лендінгу'],
    uk: 'Є «Оптимізатор лендінгів»: він стискає медіа лендінгу й оновлює посилання.',
    en: 'Use the “Landing Optimizer”: it compresses a landing’s media and fixes its links.',
    keys: ['landingOptimizer', 'landingOptimizerCaption']
  },
  {
    id: 'google-sign-in',
    asks: ['Як увійти в Soty?', 'Чи потрібен пароль?', 'Не вдалося почати вхід через Google'],
    uk: 'Натисніть «Продовжити з Google». Окремий пароль не потрібен. Якщо вхід не почався або ви його скасували, спробуйте ще раз.',
    en: 'Click “Continue with Google”. No separate password is needed. If sign-in did not start or you cancelled it, try again.',
    keys: ['continueGoogle', 'loginDescription', 'oauthError', 'oauthCancelled']
  },
  {
    id: 'account-settings',
    asks: ['Де налаштування акаунта?', 'Як змінити мову чи профіль?', 'Чи можна змінити пошту?'],
    uk: 'Відкрийте меню користувача й виберіть «Мої налаштування». Пошта береться з вашого входу через Google, змінити її там не можна.',
    en: 'Open the user menu and choose “My settings”. The email comes from your Google sign-in and cannot be changed there.',
    keys: ['account', 'accountEmailFromGoogle', 'userMenu']
  },
  {
    id: 'sign-out',
    asks: ['Як вийти з акаунта?', 'Як змінити акаунт Google?'],
    uk: 'У меню користувача натисніть «Вийти». Сеанс завершиться лише в цьому браузері, простори й файли залишаться на місці.',
    en: 'In the user menu click “Sign out”. It ends the session in this browser only; your spaces and files stay where they are.',
    keys: ['signOut', 'accountSessionDescription', 'userMenu']
  },
  {
    id: 'create-space',
    asks: ['Як створити простір?', 'Що таке простір?'],
    uk: 'Простір це спільне місце для файлів, завдань і запусків. На сторінці своїх просторів натисніть «Створити новий простір» і дайте йому назву. Для простору потрібен тариф.',
    en: 'A space is a shared place for files, tasks and launches. On the page with your spaces click “Create a new space” and name it. A space needs a plan.',
    keys: ['teamSpaceCreateNew', 'knowledgePlaceSpaceSummary', 'spaceStorageSpaceNeedsTariff']
  },
  {
    id: 'invite-member',
    asks: ['Як додати людину в простір?', 'Запросити баєра або помічника'],
    uk: 'Відкрийте вкладку «Учасники», у формі «Запросити учасника» вкажіть пошту й роль і натисніть «Надіслати запрошення». Потрібне право керувати учасниками.',
    en: 'Open the “Members” tab, in “Invite a member” enter the email and role, and click “Send invitation”. You need the right to manage members.',
    keys: ['teamSectionMembers', 'teamInviteTitle', 'teamInviteSend', 'teamInviteNoRight']
  },
  {
    id: 'invitation-problem',
    asks: [
      'Запрошення не працює',
      'Термін запрошення минув',
      'Для моєї пошти такого запрошення немає'
    ],
    uk: 'Увійдіть саме тією поштою, на яку надіслали запрошення. Якщо його термін минув або воно вже не діє, попросіть нове.',
    en: 'Sign in with exactly the email the invitation was sent to. If it has expired or is no longer valid, ask for a new one.',
    keys: ['teamInvitationLinkUnknown', 'teamInvitationLinkExpired', 'teamInvitationLinkClosed']
  },
  {
    id: 'roles',
    asks: ['Які є ролі?', 'Що може редактор і переглядач?', 'Як змінити права людині?'],
    uk: '«Адміністратор» керує людьми й вмістом, «Редактор» додає та обробляє файли, «Переглядач» дивиться й скачує. Права людини міняються на вкладці «Учасники», кнопка «Змінити дозволи».',
    en: '“Admin” manages people and content, “Editor” adds and processes files, “Viewer” views and downloads. Change a person’s rights on the “Members” tab with “Edit permissions”.',
    keys: [
      'teamRoleAdmin',
      'teamRoleEditor',
      'teamRoleViewer',
      'teamSectionMembers',
      'teamMemberEdit'
    ]
  },
  {
    id: 'seats',
    asks: ['Скільки людей можна додати?', 'У просторі немає вільних місць', 'Усі місця зайняті'],
    uk: 'Кількість місць залежить від тарифу, власник теж займає місце. Запрошення займає місце, доки його не прийнято чи не відкликано. Якщо місць немає, напишіть власнику простору.',
    en: 'The number of seats depends on the plan, and the owner takes one too. An invitation holds a seat until it is accepted or revoked. If there are no seats, write to the space owner.',
    keys: ['tariffSeatsHint', 'teamInvitationNoSeat']
  },
  {
    id: 'leave-remove-member',
    asks: ['Як вийти з простору?', 'Як прибрати людину з простору?'],
    uk: 'Людину прибирає кнопка «Вилучити з простору» на вкладці «Учасники». Самому вийти можна через «Вийти з простору»; власник спершу передає простір іншому учаснику.',
    en: 'Remove a person with “Remove from space” on the “Members” tab. To leave yourself use “Leave this space”; an owner must first hand the space to another member.',
    keys: ['teamMemberRemove', 'teamSectionMembers', 'teamLeaveAction', 'teamLeaveOwnerExplanation']
  },
  {
    id: 'upload-files',
    asks: ['Як завантажити файли в простір?', 'Як залити папку?', 'Кнопка папки не працює'],
    uk: 'У «Провідник» перетягніть файли чи папку у вікно або натисніть «Завантажити» і виберіть «Файли…» чи «Папку…».',
    en: 'In “Explorer” drag files or a folder onto the window, or click “Upload” and choose “Files…” or “Folder…”.',
    keys: [
      'teamSectionExplorer',
      'teamExplorerUpload',
      'teamExplorerUploadFiles',
      'teamExplorerUploadFolder',
      'teamExplorerFolderDropInstead'
    ]
  },
  {
    id: 'download-files',
    asks: ['Як скачати файл із простору?', 'Куди скачуються файли?'],
    uk: 'Виділіть файл і виберіть «Скачати» у правому кліку. Коли качає програма Soty, файли лежать «у папці Завантаження/Soty».',
    en: 'Select the file and choose “Download” from the right-click menu. When the Soty app downloads them, the files are “in Downloads/Soty”.',
    keys: [
      'materialActionDownload',
      'teamDownloadQueueDone',
      'knowledgePlaceExplorerActionsSummary'
    ]
  },
  {
    id: 'rename-and-folders',
    asks: ['Як перейменувати файл?', 'Як створити папку?', 'Як перемістити файли?'],
    uk: 'У «Провідник» правий клік по файлу: «Перейменувати» або «Перемістити…». Нову папку створює кнопка «Нова папка».',
    en: 'In “Explorer” right-click a file: “Rename” or “Move to…”. The “New folder” button makes a folder.',
    keys: [
      'teamSectionExplorer',
      'materialActionRename',
      'materialActionMove',
      'teamExplorerCreateFolder'
    ]
  },
  {
    id: 'tags',
    asks: ['Як поставити тег на файл?', 'Де редагувати теги?'],
    uk: 'Виділіть файли чи папку й виберіть «Теги». Список тегів простору редагується в «Налаштування простору», вкладка «Теги».',
    en: 'Select files or a folder and choose “Tags”. The space’s tag list is edited in “Space settings”, on the “Tags” tab.',
    keys: ['materialActionTags', 'teamSettingsTabTags', 'teamSpaceSettings']
  },
  {
    id: 'search',
    asks: ['Як знайти файл?', 'Пошук по простору', 'Пошук простору ще не готовий'],
    uk: 'Скористайтеся полем «Пошук» у «Провідник» і виберіть «У всьому просторі», якщо треба шукати скрізь. Ще є швидкий пошук «Перейти до…» (⌘K).',
    en: 'Use the “Search” field in “Explorer” and pick “In the whole space” to look everywhere. There is also the quick search “Go to…” (⌘K).',
    keys: [
      'teamExplorerSearchPlaceholder',
      'teamSectionExplorer',
      'searchScopeSpace',
      'knowledgePlaceSpaceFindPath'
    ]
  },
  {
    id: 'copy-link',
    asks: [
      'Як поділитися файлом?',
      'Як взяти посилання на файл?',
      'Чому колега не відкриває моє посилання?'
    ],
    uk: 'Правий клік по файлу, далі «Копіювати посилання». У просторі зі сховищем Soty воно відкривається учасникам простору, тож людину треба спершу запросити.',
    en: 'Right-click the file, then “Copy link”. In a space on Soty storage it opens for the space’s members, so invite the person first.',
    keys: ['materialActionCopyLink', 'materialSotyLinkCopied']
  },
  {
    id: 'trash-restore',
    asks: ['Видалив файл, як повернути?', 'Де кошик?', 'Скільки файли лежать у кошику?'],
    uk: 'Меню «Простір», далі «Кошик», і там «Відновити». У просторах зі сховищем Soty файл «Лежатиме в кошику 7 днів». У просторах на Google Drive термін відновлення визначає Drive.',
    en: 'Open the “Space” menu, then “Trash”, and use “Restore”. In spaces on Soty storage a file “stays in the trash for 7 days”. In Google Drive spaces, Drive decides how long files can be restored.',
    keys: [
      'knowledgePlaceSpace',
      'teamTrashEntry',
      'materialActionRestore',
      'deleteItemsBody',
      'teamTrashKeepsDrive'
    ]
  },
  {
    id: 'trash-cannot-delete',
    asks: ['Не видаляється з кошика', 'Файл ще використовує завдання чи каталог'],
    uk: 'Те, що ще використовують завдання чи каталоги, лишається в кошику. Решта видаляється назавжди, і повернути її не вийде.',
    en: 'Items still used by tasks or catalogs stay in the trash. The rest is deleted for good and cannot be brought back.',
    keys: ['teamTrashEmptyBodyR2', 'teamTrashDeleteKeptMany']
  },
  {
    id: 'storage-unreachable',
    asks: ['Браузер не може дістатися сховища Soty', 'Файли не завантажуються, помилка сховища'],
    uk: 'Вимкніть VPN чи блокувальник або запустіть Soty і спробуйте ще раз.',
    en: 'Turn off the VPN or blocker, or start Soty, and try again.',
    keys: ['spaceStorageErrorUnreachable']
  },
  {
    id: 'storage-not-answering',
    asks: [
      'Сховище Soty зараз не відповідає',
      'Файл дійшов пошкодженим',
      'Завантаження перервалося'
    ],
    uk: 'Спробуйте ще раз за хвилину. Якщо файл дійшов пошкодженим або завантаження зупинилося, завантажте його заново.',
    en: 'Try again in a minute. If the file arrived damaged or the upload stopped, upload it again.',
    keys: [
      'spaceStorageErrorUnavailable',
      'spaceStorageErrorChecksum',
      'spaceStorageErrorUploadExpired'
    ]
  },
  {
    id: 'space-full',
    asks: ['У просторі не вистачає місця', 'Закінчилось сховище'],
    uk: 'Звільніть місце в просторі або очистіть «Кошик». Скільки сховища дає тариф, видно на сторінці https://soty.pp.ua/pricing.',
    en: 'Free up space in the space or empty the “Trash”. How much storage each plan gives is shown at https://soty.pp.ua/pricing.',
    keys: ['spaceStorageErrorQuota', 'teamTrashEntry', 'publicPlanStorage']
  },
  {
    id: 'file-too-large',
    asks: ['Файл завеликий', 'Який максимальний розмір файлу?'],
    uk: 'У сховищі Soty один файл може бути до 100 ГБ. Більший зберегти не вийде.',
    en: 'On Soty storage one file can be up to 100 GB. A larger one cannot be stored.',
    keys: ['spaceStorageErrorTooLarge']
  },
  {
    id: 'no-permission',
    asks: ['У вас немає дозволу на цю дію', 'Цей простір недоступний', 'Не бачу кнопку видалення'],
    uk: 'Дії залежать від вашої ролі в просторі. Попросіть власника чи адміністратора змінити дозволи. Якщо простір недоступний, попросіть надіслати запрошення.',
    en: 'Actions depend on your role in the space. Ask the owner or an admin to change your permissions. If the space is not available, ask for an invitation.',
    keys: ['teamErrorPermissionDenied', 'teamSpaceNoAccessBody', 'teamMemberRoleHint']
  },
  {
    id: 'plans',
    asks: ['Що дає тариф?', 'Скільки коштує Soty?', 'Де подивитися тарифи?'],
    uk: 'Тариф потрібен для простору: сховище, учасники, Студія. Інструменти на комп’ютері доступні одразу після входу. Умови й ціни на https://soty.pp.ua/pricing.',
    en: 'A plan is needed for a space: storage, members, Studio. The tools on your computer are available right after sign-in. Terms and prices are at https://soty.pp.ua/pricing.',
    keys: ['publicPlansLead', 'publicFaqPlanA', 'publicPricingTitle']
  },
  {
    id: 'plan-ended',
    asks: [
      'Тариф закінчився, що з файлами?',
      'Простір призупинено',
      'Де подивитися, до якого числа тариф?'
    ],
    uk: 'Простір працює ще 3 дні, потім його призупинено; файли, завдання й учасники збережені. Власник бачить строк у «Налаштування простору», блок «Тариф».',
    en: 'The space works for 3 more days, then it is paused; files, tasks and members are kept. The owner sees the end date in “Space settings”, under “Plan”.',
    keys: ['publicFaqEndsA', 'teamSpaceSettings', 'tariffSettingsTitle']
  },
  {
    id: 'catalogs',
    asks: ['Де мої каталоги?', 'Як оновити каталог товарів?'],
    uk: 'Відкрийте меню «Простір» і пункт «Каталоги»: там стан і розклад кожного. «Оновити» запускає оновлення одразу.',
    en: 'Open the “Space” menu and choose “Catalogs”: each shows its state and schedule. “Update” runs at once.',
    keys: [
      'knowledgePlaceSpace',
      'knowledgePlaceCatalogs',
      'catalogUpdaterEntry',
      'knowledgePlaceCatalogsSummary'
    ]
  },
  {
    id: 'launches',
    asks: ['Як зробити запуск?', 'Швидкий запуск із відео'],
    uk: 'Вкладка «Запуски», кнопка «Новий запуск». Або виділіть відео в «Провідник» і виберіть «Швидкий запуск».',
    en: 'Go to the “Launches” tab and click “New launch”. Or select videos in “Explorer” and choose “Quick launch”.',
    keys: ['launchesTitle', 'launchesNew', 'teamSectionExplorer', 'materialActionLaunchQuick']
  },
  {
    id: 'studio',
    asks: ['Що таке Студія?', 'Де змонтувати відео?'],
    uk: '«Студія» це монтаж із ваших відео у вкладці простору. Для неї потрібен тариф, а готові ролики чекають на полиці.',
    en: 'The “Studio” is video editing from your own footage, a tab in your space. It needs a plan, and finished videos wait on the shelf.',
    keys: ['studioTitle', 'knowledgePlaceStudioSummary', 'publicFaqPlanA']
  }
];
