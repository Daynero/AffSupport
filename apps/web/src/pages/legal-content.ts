/**
 * The legal copy, kept free of React so the build can write it into static HTML
 * as well (vite-plugins/static-public-pages.ts): Google's verification expects
 * the Privacy Policy to be readable as HTML, not only after a script runs.
 */
import type { Language } from '../i18n';

export type LegalSection = {
  id?: string;
  heading: string;
  paragraphs: string[];
  bullets?: string[];
};

export const privacy: Record<Language, LegalSection[]> = {
  en: [
    {
      heading: 'What Soty stores',
      paragraphs: [
        'Soty uses Google Login through Supabase Auth. We store your Supabase user ID, email, display name, avatar URL, account and activity timestamps, language, plan, account status, onboarding choice and optional marketing consent.',
        'Soty does not create or store a Google password. Login tokens are handled by Supabase Auth and are separate from the optional Google Drive connection of a space.'
      ]
    },
    {
      id: 'google-drive',
      heading: 'Spaces on Google Drive',
      paragraphs: [
        'A space is where you keep your creatives, tasks and accounts, alone or with the people you invite. Its owner can optionally connect Google Drive to it. Soty asks Google only for the drive.file permission: access to the folders and files the owner selects in Google’s own folder chooser and to the files Soty creates. Soty does not request access to the rest of your Google Drive.',
        'Soty uses that access to keep the space’s catalog of the selected folders up to date and, when an authorized member of the space asks, to preview, download, upload, rename, copy or move files, create folders, create product catalogs as Google Sheets, and move items to and from Google Drive Trash. When a member shares a file by link or creates a product catalog, Soty turns on “anyone with the link can view” for that file — and, for a catalog, for the catalog sheet, its video and the pictures it uses, because the advertising platform the catalog is made for reads them by link. Soty limits these actions to the selected folders and checks the member’s Soty permissions before every operation. Soty roles do not change permissions granted directly in Google Drive.',
        'Some of this work continues while nobody has Soty open, and only for features a member of the space has turned on: Soty keeps the catalog of the selected folders in step with Google Drive; a catalog whose scheduled update is on is rewritten on that schedule, and a re-stitched copy of its video is made — by the Soty app on the computer of a member who has Soty open and may process — in a “Restitched” folder Soty creates inside the space’s folder, and the copy it replaces — a temporary file Soty made — is deleted; and when a video is deleted, the files Soty itself made from it — its transcript and its product catalogs — are moved to Google Drive Trash after a day, and its temporary re-stitched copies are deleted. Soty never deletes or moves to Trash on its own a file it did not create.',
        'The Google refresh token for a connected account is encrypted in Supabase Vault. Short-lived access tokens are used only by server-side Edge Functions. Google credentials are never sent to other members of a space, the browser, Soty Agent, product analytics, or application logs. For an explicitly requested local workflow, Soty Agent receives only a short-lived, operation-specific file transfer grant and never a Google credential.',
        'Soty stores the connected account email and the file and folder metadata needed for the space’s catalog, such as Google Drive identifiers, names, types, parent relationships, sizes, timestamps, capabilities, sync state, and workflow history. Authorized members of the space can see catalog data and file content according to their Soty permissions. File contents remain in Google Drive and are relayed by Soty only for a requested preview, download, edit, upload, or processing operation.'
      ]
    },
    {
      heading: 'Google data sharing, retention and deletion',
      paragraphs: [
        'Soty uses Google user data only to provide the space features described above. It does not sell Google user data, does not use it for advertising, and does not use it to develop, improve or train generalized artificial intelligence or machine learning models. People at Soty do not read Google user data except with your permission for support, for security reasons, or where the law requires it. Soty’s use and transfer to any other app of information received from Google APIs adheres to the Google API Services User Data Policy, including the Limited Use requirements.',
        'The owner of a space can disconnect or replace the Google Drive folder. Disconnecting removes the stored Google credential when it is no longer used by another active connection and does not delete files from Google Drive. Cached catalog metadata, provenance, and audit records can remain after disconnect to preserve the space’s history and recoverability. Contact Soty support to request deletion of this retained data, subject to security or legal retention obligations.',
        'When Soty deletes a Drive item, it moves the item to Google Drive Trash rather than permanently erasing it; Google Drive’s own retention and direct user actions control final deletion and recovery. The one exception is the temporary re-stitched copy of a video that Soty itself makes for a scheduled catalog update: when the next copy replaces it, the old one is deleted outright, because it is a working file nobody opens.'
      ]
    },
    {
      id: 'soty-storage',
      heading: 'Spaces in Soty storage',
      paragraphs: [
        'A space can keep its files in Soty’s own storage instead of Google Drive. Then the files its members add, the files Soty creates in the space (processed videos, transcripts, catalogs) and the previews Soty makes from them are stored in Cloudflare R2. File names, folders, sizes and dates are stored in Supabase.',
        'Members of the space open these files according to their Soty permissions. Soty checks the permission and issues a temporary link that works for up to 10 minutes.',
        'A file gets a public link only when a member creates one. Anyone with that link can view and download that one file until the link is closed or the file is deleted. When a member creates a product catalog, its table, video and pictures get public links too, because the advertising platform reads them by link.',
        'A deleted file stays in the space’s trash for 7 days and can be restored. A file that a task, a catalog or a launch still uses can stay there longer. When the trash is emptied, its 7 days end, or a member deletes a file for good, the file disappears from the space at once and is erased from storage 7 days later.',
        'A deleted space is closed at once, and its owner can restore it for 7 days. During these days its catalogs stay available by their links, so that ads do not break. Then Soty erases the space with all its files, without a further delay.'
      ]
    },
    {
      id: 'meta',
      heading: 'Facebook catalogs (Meta)',
      paragraphs: [
        'The owner of a space can connect a Facebook account to it to publish product catalogs. The connection uses Facebook Login for Business: Meta shows its own dialog, and the person chooses which business portfolios Soty may access. Soty asks Meta only for two permissions: business_management, to list the business portfolios the person granted, and catalog_management, to create product catalogs and product feeds in them.',
        'Soty stores the Meta user ID and name of the connected account, the access token, the ID of the business portfolio a catalog was published to, and the IDs of the catalogs and feeds Soty created. The access token is encrypted in Supabase Vault and used only by server-side Edge Functions. It is never sent to the browser, to other members of the space, to product analytics or to application logs. Only the owner who connected the account can use the connection.',
        'Soty uses Meta data only to publish and update the catalogs the owner asks for. It does not sell Meta data, does not use it for advertising or profiling, and does not use it to train artificial intelligence models. Catalogs and feeds Soty creates belong to the business portfolio they were created in; Soty never deletes them.',
        '“Disconnect” in the Uploads tab deletes the stored access token at once. Deleting the social account deletes the connection as well; a deleted space takes its connection with it when it is erased, after 7 days. Records of the catalogs and feeds Soty created stay with the space for its history and are deleted with the space or at your request to Soty support. You can also remove Soty’s access at any time in Facebook: Settings → Business integrations. How to request deletion: https://soty.pp.ua/data-deletion'
      ]
    },
    {
      heading: 'Local media processing',
      paragraphs: [
        'Videos and selected images are processed on your computer by Soty Agent. Files you process outside a space are not stored on Soty servers. Where the files of a space are kept depends on the space: on Google Drive or in Soty storage, as described above. When you explicitly publish catalog pictures, selected local or Google Drive images are copied to Cloudflare R2 and become publicly readable by link. The copies are retained until publication is revoked or the space is deleted; removing a source or leaving a space does not revoke issued catalog links. When a member turns on “Copy the video to R2” for a catalog, that catalog’s ready video is copied from Google Drive to Cloudflare R2 and the catalog links to the copy through a public link that contains no file name, folder or space details; only the active version is kept, the previous copy is deleted once the catalog is confirmed on a newer one, and the copy is removed when the option is turned off, the catalog is permanently deleted or the space is deleted. Previously downloaded copies and external caches cannot be recalled.',
        'Soty product analytics do not include filenames, local paths, FFmpeg commands with paths, transcription text or media contents.'
      ]
    },
    {
      id: 'youtube',
      heading: 'Help videos (YouTube)',
      paragraphs: [
        'Help videos in Soty are hosted on YouTube, a Google service. When you open help that has a video, your browser loads the video’s cover picture from YouTube’s servers, so Google receives your IP address, browser details and the address of the Soty site. The YouTube player loads only after you start a video; from then on Google also receives data about the viewing. Google handles this data under its own Privacy Policy: https://policies.google.com/privacy',
        'Soty opens the player through youtube-nocookie.com and does not send Google your name, email or Soty account. Soty itself stores which help you opened and which videos you finished.'
      ]
    },
    {
      heading: 'Limited product analytics',
      paragraphs: [
        'Soty records a small set of first-party events in Supabase to understand sign-ins, tool use, agent connectivity and aggregate compression outcomes. Examples include video counts, aggregate byte sizes, savings percentage, broad settings, duration, success category, app version, agent version, language and broad platform.',
        'Soty does not add Google Analytics, advertising pixels, manual IP collection, device fingerprints or third-party marketing trackers at this stage.'
      ]
    },
    {
      heading: 'Marketing choice',
      paragraphs: [
        'Google Login is not marketing consent. The news checkbox is off by default, is never required to use Soty and can be changed on the Account page. Soty does not send marketing email at this stage.'
      ]
    },
    {
      heading: 'Your choices and deletion',
      paragraphs: [
        'You can change your name, language and marketing choice on the Account page. To permanently delete your account, contact Soty support at the email below.',
        'Deleting the account removes the Auth user and profile. Product events may be retained only after their user ID is removed, so they can no longer be tied to the deleted account.'
      ]
    },
    {
      heading: 'Contact',
      paragraphs: ['For any privacy questions, contact Soty support at the email below.']
    }
  ],
  uk: [
    {
      heading: 'Які дані зберігає Soty',
      paragraphs: [
        'Soty використовує Google Login через Supabase Auth. Ми зберігаємо ваш Supabase user ID, email, ім’я для відображення, URL аватара, час створення й активності, мову, план, статус акаунта, вибір onboarding та необов’язкову маркетингову згоду.',
        'Soty не створює і не зберігає пароль Google. Токени входу обробляє Supabase Auth; вони не пов’язані з необов’язковим підключенням Google Drive до простору.'
      ]
    },
    {
      id: 'google-drive',
      heading: 'Простори на Google Drive',
      paragraphs: [
        'Простір — це місце для ваших креативів, завдань і акаунтів, де ви працюєте самі або з людьми, яких запросили. Його власник може за бажанням підключити до нього Google Drive. Soty просить у Google лише дозвіл drive.file: доступ до папок і файлів, які власник вибирає у власному вікні вибору Google, та до файлів, створених Soty. Доступу до решти вашого Google Drive Soty не запитує.',
        'Soty використовує цей доступ, щоб підтримувати каталог вибраних папок в актуальному стані, а на запит уповноваженого учасника простору — показувати, скачувати, завантажувати, перейменовувати, копіювати й переміщувати файли, створювати папки, створювати каталоги товарів як Google-таблиці та переносити об’єкти до кошика Google Drive і назад. Коли учасник ділиться файлом за посиланням або створює каталог товарів, Soty вмикає для цього файла доступ «усі, хто має посилання, можуть переглядати» — а для каталогу також для самої таблиці, її відео та картинок, які вона використовує, бо рекламна платформа, для якої зроблено каталог, читає їх за посиланням. Soty обмежує ці дії вибраними папками й перед кожною операцією перевіряє дозволи учасника у Soty. Ролі Soty не змінюють дозволи, надані безпосередньо в Google Drive.',
        'Частина цієї роботи триває й тоді, коли Soty ні в кого не відкритий, і лише для функцій, які увімкнув учасник простору: Soty тримає каталог вибраних папок у відповідності з Google Drive; каталог товарів з увімкненим оновленням за розкладом переписується за цим розкладом, а перезашита копія його відео створюється — застосунком Soty на компʼютері учасника, у якого відкритий Soty і є право обробляти, — в папці «Restitched», яку Soty створює всередині папки простору, а копія, яку вона замінює, — тимчасовий файл, зроблений самим Soty, — видаляється; а коли відео видалено, файли, які Soty сам зробив із нього — транскрипт і каталоги товарів, — через добу переносяться до кошика Google Drive, а тимчасові перезашиті копії видаляються. Файл, який Soty не створював, він сам ніколи не видаляє й не переносить до кошика.',
        'Google refresh token підключеного акаунта зберігається зашифрованим у Supabase Vault. Короткочасні access tokens використовують лише серверні Edge Functions. Google credentials ніколи не передаються іншим учасникам простору, браузеру, Soty Agent, продуктовій аналітиці чи журналам застосунку. Для явно запущеної локальної операції Soty Agent отримує лише короткочасний дозвіл на передачу конкретного файла й ніколи не отримує Google credential.',
        'Soty зберігає email підключеного акаунта та метадані файлів і папок, потрібні для каталогу простору: Google Drive identifiers, назви, типи, зв’язки з батьківськими папками, розміри, timestamps, capabilities, стан синхронізації й історію операцій. Уповноважені учасники простору бачать дані каталогу та вміст файлів відповідно до своїх дозволів Soty. Вміст файлів залишається в Google Drive і передається через Soty лише для запитаного preview, download, edit, upload або processing.'
      ]
    },
    {
      heading: 'Передавання, зберігання й видалення даних Google',
      paragraphs: [
        'Soty використовує дані користувача Google лише для описаних вище функцій просторів. Soty не продає дані користувача Google, не використовує їх для реклами й не використовує для розробки, покращення чи навчання узагальнених моделей штучного інтелекту або машинного навчання. Люди в Soty не читають дані користувача Google, окрім як з вашого дозволу для підтримки, з міркувань безпеки або коли цього вимагає закон. Використання та передавання в інші застосунки інформації, отриманої Soty від Google APIs, відповідає Google API Services User Data Policy, зокрема вимогам Limited Use.',
        'Власник простору може від’єднати або замінити папку Google Drive. Від’єднання видаляє збережений Google credential, коли його більше не використовує інше активне підключення, і не видаляє файли з Google Drive. Кешовані метадані каталогу, provenance та audit records можуть залишатися після від’єднання для збереження історії простору й можливості відновлення. Щоб попросити про видалення цих даних, зверніться до підтримки Soty; можуть діяти обов’язкові строки зберігання для безпеки чи згідно із законом.',
        'Коли Soty видаляє об’єкт Drive, він переноситься до кошика Google Drive, а не стирається назавжди; остаточне видалення й відновлення визначаються правилами Google Drive та прямими діями користувача. Єдиний виняток — тимчасова перезашита копія відео, яку Soty сам робить для оновлення каталогу за розкладом: коли її замінює наступна копія, стара видаляється одразу, бо це робочий файл, який ніхто не відкриває.'
      ]
    },
    {
      id: 'soty-storage',
      heading: 'Простори у сховищі Soty',
      paragraphs: [
        'Простір може зберігати файли у власному сховищі Soty, а не на Google Drive. Тоді файли, які додають учасники, файли, які Soty створює в просторі (оброблені відео, транскрипти, каталоги), та зроблені з них прев’ю зберігаються в Cloudflare R2. Назви файлів, папки, розміри й дати зберігаються в Supabase.',
        'Учасники простору відкривають ці файли відповідно до своїх дозволів у Soty. Soty перевіряє дозвіл і видає тимчасове посилання, яке діє до 10 хвилин.',
        'Публічне посилання на файл з’являється лише тоді, коли його створив учасник. Кожен, хто має це посилання, може переглянути й скачати один цей файл, доки посилання не закрито або файл не видалено. Коли учасник створює каталог товарів, публічні посилання отримують також таблиця, відео та картинки каталогу, бо рекламна платформа читає їх за посиланням.',
        'Видалений файл лежить у кошику простору 7 днів, і його можна відновити. Файл, який ще використовує завдання, каталог або запуск, може лишатися там довше. Коли кошик очищено, 7 днів минули або учасник видалив файл назавжди, файл одразу зникає з простору, а зі сховища стирається через 7 днів.',
        'Видалений простір закривається одразу, і власник може відновити його протягом 7 днів. У ці дні його каталоги доступні за своїми посиланнями, щоб реклама не зламалася. Потім Soty стирає простір з усіма файлами, уже без додаткової затримки.'
      ]
    },
    {
      id: 'meta',
      heading: 'Каталоги Facebook (Meta)',
      paragraphs: [
        'Власник простору може підключити до нього акаунт Facebook, щоб публікувати каталоги товарів. Підключення йде через Facebook Login for Business: Meta показує своє вікно, і людина сама обирає, до яких бізнес-портфоліо Soty матиме доступ. Soty просить у Meta лише два дозволи: business_management — щоб показати список бізнес-портфоліо, які людина надала, і catalog_management — щоб створювати в них каталоги товарів і фіди.',
        'Soty зберігає Meta user ID та ім’я підключеного акаунта, токен доступу, ID бізнес-портфоліо, куди опубліковано каталог, і ID каталогів та фідів, створених Soty. Токен доступу зашифрований у Supabase Vault і використовується лише серверними Edge Functions. Він ніколи не потрапляє в браузер, до інших учасників простору, у продуктову аналітику чи журнали застосунку. Користуватися підключенням може лише власник, який його зробив.',
        'Soty використовує дані Meta лише для публікації й оновлення каталогів, які просить власник. Soty не продає дані Meta, не використовує їх для реклами чи профілювання і не навчає на них моделі штучного інтелекту. Каталоги й фіди, створені Soty, належать бізнес-портфоліо, де їх створено; Soty їх не видаляє.',
        '«Відключити» у вкладці «Заливи» одразу видаляє збережений токен. Видалення соца теж видаляє підключення, а разом із видаленим простором воно стирається через 7 днів. Записи про створені Soty каталоги й фіди лишаються з простором для історії й видаляються разом із простором або на запит до підтримки Soty. Також доступ Soty можна забрати будь-коли у Facebook: Налаштування → Бізнес-інтеграції. Як попросити видалення: https://soty.pp.ua/data-deletion'
      ]
    },
    {
      heading: 'Локальна обробка медіа',
      paragraphs: [
        'Відео й вибрані зображення обробляються на вашому комп’ютері через Soty Agent. Файли, які ви обробляєте поза простором, на серверах Soty не зберігаються. Де лежать файли простору, залежить від простору: на Google Drive або у сховищі Soty, як описано вище. Коли ви явно публікуєте картинки каталогу, вибрані локальні або Google Drive зображення копіюються в Cloudflare R2 і стають публічно доступними за посиланням. Копії зберігаються до відкликання публікації або видалення простору; прибирання джерела чи вихід із простору не відкликають видані посилання каталогів. Коли учасник вмикає для каталогу «Копіювати відео в R2», готове відео цього каталогу копіюється з Google Drive у Cloudflare R2, і каталог посилається на копію за публічним посиланням, у якому немає назви файлу, папки чи даних простору; зберігається лише активна версія, попередня копія видаляється, щойно каталог підтверджено на новій, а копія прибирається, коли опцію вимкнено, каталог остаточно видалено або простір видалено. Уже завантажені копії та зовнішні кеші неможливо відкликати.',
        'Продуктова аналітика Soty не містить назв файлів, локальних шляхів, FFmpeg-команд зі шляхами, тексту транскрипцій або вмісту медіа.'
      ]
    },
    {
      id: 'youtube',
      heading: 'Відео в довідці (YouTube)',
      paragraphs: [
        'Відео в довідці Soty розміщені на YouTube, сервісі Google. Коли ви відкриваєте довідку з відео, браузер завантажує його обкладинку із серверів YouTube, тож Google отримує вашу IP-адресу, дані браузера й адресу сайту Soty. Плеєр YouTube завантажується лише після того, як ви запустили відео; відтоді Google отримує й дані про перегляд. Google обробляє ці дані за власною політикою: https://policies.google.com/privacy',
        'Soty відкриває плеєр через youtube-nocookie.com і не передає Google ваше ім’я, email чи акаунт Soty. Сам Soty зберігає, яку довідку ви відкривали і які відео додивилися.'
      ]
    },
    {
      heading: 'Обмежена продуктова аналітика',
      paragraphs: [
        'Soty записує невеликий набір first-party подій у Supabase, щоб розуміти входи, використання інструментів, підключення агента та агреговані результати стиснення. Це може бути кількість відео, сумарні розміри в байтах, відсоток економії, загальні налаштування, тривалість, категорія результату, версії застосунку й агента, мова та широка категорія платформи.',
        'На цьому етапі Soty не додає Google Analytics, рекламні pixels, ручний збір IP, device fingerprint чи сторонні маркетингові trackers.'
      ]
    },
    {
      heading: 'Маркетингова згода',
      paragraphs: [
        'Google Login не є маркетинговою згодою. Галочка новин вимкнена за замовчуванням, не потрібна для роботи Soty і змінюється на сторінці Акаунт. На цьому етапі Soty не надсилає маркетингові листи.'
      ]
    },
    {
      heading: 'Ваш вибір і видалення',
      paragraphs: [
        'На сторінці Акаунт можна змінити ім’я, мову та маркетинговий вибір. Щоб назавжди видалити акаунт, напишіть у підтримку Soty на пошту, вказану нижче.',
        'Видалення прибирає Auth user і профіль. Продуктові події можуть залишатися лише після видалення user ID, тому їх більше не можна пов’язати з видаленим акаунтом.'
      ]
    },
    {
      heading: 'Контакт',
      paragraphs: [
        'З будь-яких питань щодо приватності звертайтеся до підтримки Soty на пошту, вказану нижче.'
      ]
    }
  ]
};

export const terms: Record<Language, LegalSection[]> = {
  en: [
    {
      heading: 'The product',
      paragraphs: [
        'Soty is provided as a tool for local media workflows. The current release is an MVP product and may change, be interrupted or contain defects.'
      ]
    },
    {
      heading: 'Your files and lawful use',
      paragraphs: [
        'You are responsible for the files you choose to process and for having the rights and permissions required to use them. You must not use Soty for unlawful activity, infringement, abuse or harm.'
      ]
    },
    {
      heading: 'Local processing and results',
      paragraphs: [
        'Soty Agent processes videos and images locally on your computer. Soty does not store on its servers the files you process outside a space. The files of a space in Soty storage are stored in Cloudflare R2, as the Privacy Policy describes. Explicitly published catalog pictures are an exception: copies are stored in Cloudflare R2 and publicly accessible by link until revoked or the space is deleted. Users must be authorized to publish selected images; removing an original does not remove issued copies. A catalog video is a second, per-catalog exception: when an authorized member turns on “Copy the video to R2”, the catalog’s ready video is stored in Cloudflare R2 and publicly accessible through a link that contains no file name, folder or space details; only the active version is retained, and the copy is deleted when it is replaced, when the option is turned off, or when the catalog or the space is deleted.',
        'Compression output depends on the source files, codecs, system environment and settings you select. Estimates are not guarantees. Review completed output before relying on it and keep your originals until you are satisfied.'
      ]
    },
    {
      heading: 'Availability and responsibility',
      paragraphs: [
        'The MVP product is provided without a promise of uninterrupted availability or fitness for a specific purpose to the extent permitted by applicable law. Nothing in these terms excludes rights that cannot legally be excluded.'
      ]
    },
    {
      heading: 'Contact',
      paragraphs: ['For any questions about these terms, contact Soty support at the email below.']
    }
  ],
  uk: [
    {
      heading: 'Продукт',
      paragraphs: [
        'Soty надається як інструмент для локальної роботи з медіа. Поточна версія має статус MVP і може змінюватися, тимчасово не працювати або містити помилки.'
      ]
    },
    {
      heading: 'Ваші файли та законне використання',
      paragraphs: [
        'Ви відповідаєте за файли, які обираєте для обробки, та за наявність потрібних прав і дозволів. Заборонено використовувати Soty для незаконної діяльності, порушення прав, зловживань або завдання шкоди.'
      ]
    },
    {
      heading: 'Локальна обробка та результати',
      paragraphs: [
        'Soty Agent обробляє відео й зображення локально на вашому комп’ютері. Файли, які ви обробляєте поза простором, Soty на своїх серверах не зберігає. Файли простору у сховищі Soty зберігаються в Cloudflare R2, як описано в Політиці конфіденційності. Виняток — явно опубліковані картинки каталогу: їхні копії зберігаються в Cloudflare R2 і публічно доступні за посиланням до відкликання або видалення простору. Користувач повинен мати право публікувати вибрані зображення; видалення оригіналу не видаляє видані копії. Другий виняток, окремо для кожного каталогу, — відео каталогу: коли уповноважений учасник вмикає «Копіювати відео в R2», готове відео каталогу зберігається в Cloudflare R2 і публічно доступне за посиланням, у якому немає назви файлу, папки чи даних простору; зберігається лише активна версія, а копія видаляється при заміні, при вимкненні опції або при видаленні каталогу чи простору.',
        'Результат стиснення залежить від вихідних файлів, кодеків, системного середовища й вибраних налаштувань. Оцінки не є гарантією. Перевіряйте готовий результат і зберігайте оригінали, доки не переконаєтеся в його якості.'
      ]
    },
    {
      heading: 'Доступність і відповідальність',
      paragraphs: [
        'MVP-продукт надається без обіцянки безперервної доступності чи придатності для конкретної мети в межах, дозволених законом. Ці умови не обмежують права, які не можуть бути законно обмежені.'
      ]
    },
    {
      heading: 'Контакт',
      paragraphs: [
        'З будь-яких питань щодо цих умов звертайтеся до підтримки Soty на пошту, вказану нижче.'
      ]
    }
  ]
};

/** /data-deletion: Meta's «Data deletion instructions URL» (087). */
export const dataDeletion: Record<Language, LegalSection[]> = {
  en: [
    {
      id: 'facebook',
      heading: 'Facebook (Meta) connection',
      paragraphs: [
        'In Soty, open your space → Uploads, choose the connected social account and click “Disconnect”. Soty deletes the stored Meta access token at once.',
        'To remove Soty’s access on Facebook too: Facebook → Settings & privacy → Settings → Business integrations → SOTY → Remove.'
      ]
    },
    {
      heading: 'Everything else Soty keeps about the connection',
      paragraphs: [
        'Write to Soty support at the address below, from the email of your Soty account, with the subject “Delete my data”. Name the space and, if you want, the Facebook account. We delete the Meta user ID, name and the records of catalogs and feeds Soty created, and confirm by email within 30 days.',
        'Catalogs already created in your business portfolio belong to you; delete them in Commerce Manager if you no longer need them.'
      ]
    },
    {
      heading: 'Your Soty account',
      paragraphs: [
        'To delete your whole Soty account, write to the same address with the subject “Delete my account”. What Soty stores is described in the Privacy Policy: https://soty.pp.ua/privacy'
      ]
    }
  ],
  uk: [
    {
      id: 'facebook',
      heading: 'Підключення Facebook (Meta)',
      paragraphs: [
        'У Soty відкрийте простір → «Заливи», оберіть підключений соц і натисніть «Відключити». Soty одразу видаляє збережений токен Meta.',
        'Щоб забрати доступ і у Facebook: Facebook → Налаштування та конфіденційність → Налаштування → Бізнес-інтеграції → SOTY → Видалити.'
      ]
    },
    {
      heading: 'Усе інше, що Soty зберігає про підключення',
      paragraphs: [
        'Напишіть до підтримки Soty на пошту, вказану нижче, з пошти вашого акаунта Soty, з темою «Delete my data». Вкажіть простір і, за бажанням, акаунт Facebook. Ми видалимо Meta user ID, ім’я та записи про каталоги й фіди, створені Soty, і підтвердимо листом протягом 30 днів.',
        'Каталоги, вже створені у вашому бізнес-портфоліо, належать вам; видаліть їх у Commerce Manager, якщо вони не потрібні.'
      ]
    },
    {
      heading: 'Акаунт Soty',
      paragraphs: [
        'Щоб видалити весь акаунт Soty, напишіть на ту саму адресу з темою «Delete my account». Що зберігає Soty, описано в Політиці конфіденційності: https://soty.pp.ua/privacy'
      ]
    }
  ]
};
