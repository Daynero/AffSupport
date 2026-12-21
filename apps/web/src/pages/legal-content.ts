/**
 * The legal copy, kept free of React so the build can write it into static HTML
 * as well (vite-plugins/static-public-pages.ts): Google's verification expects
 * the Privacy Policy to be readable as HTML, not only after a script runs.
 *
 * A paragraph is a plain string, or a list with an optional lead-in line.
 */
import type { Language } from '../i18n';

export type LegalBlock = string | { lead?: string; items: string[] };

export type LegalSection = {
  id?: string;
  heading: string;
  paragraphs: LegalBlock[];
};

export const privacy: Record<Language, LegalSection[]> = {
  en: [
    {
      heading: 'In short',
      paragraphs: [
        {
          items: [
            'You sign in to Soty only with a Google account. We never see or store your Google password.',
            'Files of new spaces are kept in Soty storage. This is Cloudflare R2 storage that Soty manages. Only older spaces still use Google Drive.',
            'Compression, stitching, transcription and video rendering run on your computer, in the Soty app. When you work in a space, the finished result is saved to the space.',
            'When you press a button for an AI action, Soty sends the text or frames that action needs to Anthropic (Claude models). Soty does not keep the request. It keeps the result.',
            'File links and published catalogs open without signing in. Anyone who has the link can see the file.',
            'We measure how Soty is used with our own events. There are no third-party trackers or ads. Events contain no file names, paths or transcript text.',
            'The people who run Soty have technical access to the database and the storage. Administrators can see your email, name, tariff and storage size.'
          ]
        }
      ]
    },
    {
      heading: 'What data we store',
      paragraphs: [
        'Account. Sign-in works through Google and the Supabase service. After you sign in we store: your account ID, email, name, link to your Google profile photo, language, tariff, account status (active or blocked), sign-up date, time of last activity, whether you finished the first-run introduction, your settings, and your news consent (with its date, if you gave it). Supabase also stores the sign-in data Google provides: email, name, photo and Google ID.',
        'Space. A space is a place to work alone or with a team. In it we store what you and other members put there: files and folders, tasks and their descriptions, tags, product catalogs, ad launches, ad accounts and daily spend, Studio projects, invitations, member roles and the history of actions.',
        'Transcript text. When you transcribe a video in a space, the text is saved in the space as a file and in the database so search works. A translation of a transcript is saved in the database. A translation of a text you transcribed in the app on your computer, outside a space, is also saved in the database and linked only to your account.',
        'Assistant conversations. Your messages to the assistant, its answers and its cards are saved in the database. Only you can see them. A conversation is deleted about 8 days after its last message.',
        'Credits and tariffs. We keep a record of credits: how many were granted, spent and returned, and for which feature. For tariffs we keep the plan, the term, the number of seats and the history of changes.',
        'What we do not collect. We do not ask for an ID document or a phone number. Soty holds no payment details: payment happens outside the product. The site has no advertising pixels and no third-party analytics.'
      ]
    },
    {
      heading: 'Space files (Soty storage)',
      paragraphs: [
        "New spaces keep their files in Soty storage. Technically this is Cloudflare R2, a cloud storage service of Cloudflare. Files are uploaded to and read from the storage through temporary links that Soty's server issues. Reads go through a Soty address on Cloudflare.",
        {
          lead: 'The storage holds:',
          items: [
            'files you or other members uploaded;',
            'thumbnails, preview frames and video sprites that Soty makes;',
            'processing results: compressed and stitched videos, transcripts;',
            'Studio materials and results, if you saved them to the space;',
            'task attachments;',
            'videos of product catalogs.'
          ]
        },
        'Identical files within one space are stored once.',
        'Members of a space can reach its files according to their role. The server checks the role before every action.',
        "Trash. A deleted file first goes to the space's trash. Later it is deleted for good. You can also delete a file at once, without the trash, or empty the trash. A file that a task, a catalog or a launch still uses stays in the trash until nothing uses it.",
        'Deleting a space. The owner can delete a space. Its files in Soty storage, catalogs, tasks, launches, ad accounts, invitations and history go with it. Soty deletes the files from storage automatically after the space is deleted. If the space has other members, the owner first hands ownership to one of them.',
        'Limit. By default a space has 25 GB. An administrator can change the limit.'
      ]
    },
    {
      heading: 'Processing on your computer',
      paragraphs: [
        {
          lead: 'The Soty app for macOS and Windows runs on your computer. It:',
          items: [
            'compresses videos and stitches intros and end cards;',
            'transcribes speech in videos;',
            'renders videos from Studio;',
            'downloads files from a space for processing and uploads the finished result back, when you work in a space.'
          ]
        },
        "These actions happen on your computer. The video is not sent to Soty's servers for them. Only the finished result that you save to a space reaches the server.",
        'Speech recognition models. When a transcription model is needed for the first time, the app downloads it from Hugging Face. Hugging Face sees your IP address and the download request. It does not receive your files.',
        'Updates. Soty installers and updates are downloaded from GitHub. GitHub sees your IP address and the download request.',
        'App journal. On your computer the app keeps a short technical journal: event category, code, time and a few numbers. It contains no paths, file names, links, commands or error text. The Soty website forwards this journal to our database so we can look into a failure without asking you. The server checks every record again and drops anything outside these rules. Journal records are deleted from the database after 30 days.'
      ]
    },
    {
      heading: 'AI actions',
      paragraphs: [
        'Some Soty features use Claude models from Anthropic. They run only after you press a button. The price in credits is shown on the button before you press it.',
        {
          lead: 'What is sent:',
          items: [
            'Transcript translation — the transcript text, split into sentences.',
            'Auto inserts in Studio — voiceover phrases, your short wish note, and the names of folders and clips. The clips themselves are not sent.',
            'Finding inserts in a finished video — small frames from the video, one per piece. The frames are not kept.',
            "Assistant — your messages and the space's launch data needed for the answer: names, links, settings."
          ]
        },
        "The request goes through Soty's server to Anthropic. Soty's server does not keep the content of the request. It records only figures: model, token counts, cost and duration. The result (translation, insert plan, assistant answer) is saved in the database to show it to you and to avoid charging credits twice.",
        'We do not use your data to train our own models.',
        "Failure monitoring. Soty looks for failures in the product by itself. A description of a failure may be sent to a Claude model to write a short explanation for the Soty team. Such a description contains IDs, space names and technical signs of the failure. Emails and people's names are removed before it is sent. A short failure message, which may include a space name, reaches the Soty team in Telegram."
      ]
    },
    {
      heading: 'Who else processes data',
      paragraphs: [
        'Supabase — Account, space data, analytics events, app journal, transcript and translation text, assistant conversations — Sign-in, database, server functions, storage of older pictures',
        'Google — Sign-in data; for older spaces, the files and folders access was granted to — Sign-in with Google; files of older spaces on Google Drive',
        'Cloudflare — Space files, published catalog pictures, videos and feeds; technical request data (IP address, browser) — Soty storage (R2), serving files by link, catalog pictures and videos, website hosting',
        'Anthropic — What the "AI actions" section describes — AI actions',
        'Resend — Recipient email, email text, space name — Service emails: space invitations and tariff emails',
        'Telegram — A short failure description; whatever you write in Telegram yourself — Failure messages to the Soty team; contact for connecting a tariff',
        'GitHub — IP address and download request — App installers and updates',
        'Hugging Face — IP address and download request — Speech recognition models',
        'We do not sell data and do not share it with ad networks.'
      ]
    },
    {
      heading: 'Who at Soty has access',
      paragraphs: [
        {
          lead: 'Soty administrators see in the admin panel:',
          items: [
            'email, name, language, sign-up and activity dates, account status, news consent;',
            'space tariffs, owners, number of seats, storage used, credits;',
            'app versions and overall tool usage figures;',
            'tariff requests and waiting lists;',
            'failure reports, which may include space names.'
          ]
        },
        'An administrator can block an account, grant or change a tariff, grant credits and export the list of people who agreed to news.',
        "Technical access. The people who build and run Soty have technical access to the database and the storage. So they can technically open a space's data and files. We do so only for support at your request, to fix a failure, for security, or when the law requires it. The admin panel does not show file contents.",
        "Space members see a space's files and data according to the role its owner gave them."
      ]
    },
    {
      heading: 'Analytics',
      paragraphs: [
        'Soty records its own events in the Supabase database: sign-in and sign-out, opening sections and tools, connecting the app, processing results (file count, sizes, saving percentage, duration, error category), website and app versions, language, platform type. Events are linked to your account, session and app installation.',
        'Events contain no file or folder names, paths, email, transcript text, file contents or access tokens. The server accepts only fields and values allowed in advance.',
        'We do not use Google Analytics, advertising pixels or third-party trackers. We do not record IP addresses in events.'
      ]
    },
    {
      heading: 'Public links',
      paragraphs: [
        'File link. A space member can copy a link to a file. Anyone with the link can view and download that one file without signing in. The link works until the file is moved to the trash or deleted, or while the space is active. There is no separate "close link" button now. To close access, move the file to the trash.',
        'Product catalogs. A catalog is made for advertising platforms, so its feed, pictures and videos are available by link without signing in. For a catalog in Soty storage the feed is a CSV file at a Soty address. The links contain no file, folder or space names. Copies are removed when the catalog is deleted, the video is replaced, publishing is turned off, or the space is deleted.',
        'What cannot be recalled. If someone has already downloaded a file, or a platform has kept its own copy, Soty cannot take it back.'
      ]
    },
    {
      heading: 'Retention and deletion',
      paragraphs: [
        'Account and profile — While the account exists',
        'Space files and data — While the space exists; files in the trash, until they are deleted from the trash for good',
        'Assistant conversations — About 8 days after the last message',
        'AI results and translations — While the space or account exists; failed translation attempts, 7 days',
        'App journal in the database — 30 days',
        'A space after its tariff is suspended — We keep the data of a suspended space. If we decide to delete it after a certain period, we will warn you by email at least 30 days before.',
        {
          lead: 'Deleting your account. There is no delete button in Soty yet. Write to support and we will delete the account. If you own a space with other members, first hand ownership to someone or delete the space. After deletion:',
          items: [
            'the account and profile, space memberships, your assistant conversations, personal translations and credit records are removed;',
            'analytics events lose their link to you;',
            "the space's history keeps your name on the records you made, so the space's history stays whole."
          ]
        }
      ]
    },
    {
      heading: 'News and service emails',
      paragraphs: [
        'The "news" checkbox is off by default. Soty works without it. You can change it on the "Account" page. Signing in with Google is not consent to news. Soty does not send news emails at the moment.',
        {
          lead: 'Service emails are sent without separate consent, because a space does not work properly without them:',
          items: [
            'invitations to a space;',
            "tariff emails: the term ends soon, the term has ended, the space is suspended, the tariff is connected or extended, a member's reminder to the owner."
          ]
        }
      ]
    },
    {
      heading: 'Your rights and choices',
      paragraphs: [
        {
          lead: 'You can:',
          items: [
            'change your name, language and news consent on the "Account" page;',
            'download your files from a space;',
            'delete files, catalogs, links (through the trash) and spaces;',
            'ask for a copy of your data, a correction or deletion by writing to support;',
            'ask us to delete your account by writing to support.'
          ]
        },
        'Depending on your country you may have other rights, including the right to complain to a data protection authority.'
      ]
    },
    {
      id: 'google-drive',
      heading: 'Older spaces on Google Drive',
      paragraphs: [
        'A space could previously keep its files in Google Drive. New spaces on Google Drive cannot be created. This section covers spaces that are already connected to Google Drive.',
        "A space is where you keep your creatives, tasks and accounts, alone or with the people you invite. The owner of such a space connected Google Drive to it. Soty asks Google only for the drive.file permission: access to the folders and files the owner selects in Google's own folder chooser and to the files Soty creates. Soty does not request access to the rest of your Google Drive.",
        'Soty uses that access to keep the space\'s catalog of the selected folders up to date and, when an authorized member of the space asks, to preview, download, upload, rename, copy or move files, create folders, create product catalogs as Google Sheets, and move items to and from Google Drive Trash. When a member shares a file by link or creates a product catalog, Soty turns on "anyone with the link can view" for that file — and, for a catalog, for the catalog sheet, its video and the pictures it uses, because the advertising platform the catalog is made for reads them by link. Soty limits these actions to the selected folders and checks the member\'s Soty permissions before every operation. Soty roles do not change permissions granted directly in Google Drive.',
        'Some of this work continues while nobody has Soty open, and only for features a member of the space has turned on: Soty keeps the catalog of the selected folders in step with Google Drive; a catalog whose scheduled update is on is rewritten on that schedule, and a re-stitched copy of its video is made — by the Soty app on the computer of a member who has Soty open and may process — in a "Restitched" folder Soty creates inside the space\'s folder, and the copy it replaces — a temporary file Soty made — is deleted; and when a video is deleted, the files Soty itself made from it — its transcript and its product catalogs — are moved to Google Drive Trash after a day, and its temporary re-stitched copies are deleted. Soty never deletes or moves to Trash on its own a file it did not create.',
        'When a member publishes catalog pictures or turns on "Copy the video to R2" for a catalog, Soty copies those pictures or the ready video from Google Drive to Cloudflare R2 storage. The copies are available through a link that contains no file name, folder or space details. Only the current version of the video is kept. The copy is removed when the option is turned off, the catalog is deleted for good, or the space is deleted. Removing the source or leaving the space does not revoke picture links already issued.',
        "The Google refresh token for a connected account is encrypted in Supabase Vault. Short-lived access tokens are used only by Soty's server functions. Google credentials are never sent to other members of a space, the browser, the Soty app on your computer, product analytics, or application logs. For an explicitly requested processing job on your computer, the Soty app receives only a short-lived, operation-specific file transfer grant and never a Google credential.",
        "Soty stores the connected account email and the file and folder metadata needed for the space's catalog, such as Google Drive identifiers, names, types, parent relationships, sizes, timestamps, capabilities, sync state, and workflow history. Authorized members of the space can see catalog data and file content according to their Soty permissions. File contents remain in Google Drive and are relayed by Soty only for a requested preview, download, edit, upload, or processing operation.",
        "Soty uses Google user data only to provide the space features described above. It does not sell Google user data, does not use it for advertising, and does not use it to develop, improve or train generalized artificial intelligence or machine learning models. People at Soty do not read Google user data except with your permission for support, for security reasons, or where the law requires it. Soty's use and transfer to any other app of information received from Google APIs adheres to the Google API Services User Data Policy, including the Limited Use requirements.",
        "The owner of a space can disconnect or replace the Google Drive folder. Disconnecting removes the stored Google credential when it is no longer used by another active connection and does not delete files from Google Drive. Cached catalog metadata, provenance, and audit records can remain after disconnect to preserve the space's history and recoverability. Contact Soty support to request deletion of this retained data, subject to security or legal retention obligations.",
        "When Soty deletes a Drive item, it moves the item to Google Drive Trash rather than permanently erasing it; Google Drive's own retention and direct user actions control final deletion and recovery. The one exception is the temporary re-stitched copy of a video that Soty itself makes for a scheduled catalog update: when the next copy replaces it, the old one is deleted outright, because it is a working file nobody opens."
      ]
    },
    {
      heading: 'Changes to this policy',
      paragraphs: [
        'Soty is developing. Features appear, change and disappear. When what we collect or whom we share it with changes, we update this policy and the date at the top. We will announce significant changes in the product or by email before they take effect.'
      ]
    },
    {
      heading: 'Contact',
      paragraphs: ['For privacy questions, write to Soty support at the email below.']
    }
  ],
  uk: [
    {
      heading: 'Коротко',
      paragraphs: [
        {
          items: [
            'Увійти в Soty можна лише через обліковий запис Google. Пароля Google ми не бачимо й не зберігаємо.',
            'Файли нових просторів лежать у сховищі Soty. Це сховище Cloudflare R2, яким керує Soty. Простори на Google Drive лишилися тільки старі.',
            "Стиснення, зашивка, транскрибація й рендер відео відбуваються на вашому комп'ютері, у застосунку Soty. Готовий результат потрапляє в простір, якщо ви працюєте в просторі.",
            'Коли ви натискаєте кнопку з дією штучного інтелекту, Soty передає потрібний для неї текст або кадри компанії Anthropic (моделі Claude). Сам запит Soty не зберігає. Результат зберігає.',
            'Посилання на файл і опубліковані каталоги відкриваються без входу. Хто має посилання, той бачить файл.',
            'Ми рахуємо, як користуються Soty, власними подіями. Сторонніх трекерів і реклами немає. Назв файлів, шляхів і тексту транскриптів у подіях немає.',
            "Люди, які обслуговують Soty, мають технічний доступ до бази й сховища. Адміністратори бачать вашу пошту, ім'я, тариф і розмір сховища."
          ]
        }
      ]
    },
    {
      heading: 'Які дані ми зберігаємо',
      paragraphs: [
        "Акаунт. Вхід працює через Google і сервіс Supabase. Після входу ми зберігаємо: ідентифікатор акаунта, пошту, ім'я, посилання на фото профілю з Google, мову, тариф, стан акаунта (активний чи заблокований), дату реєстрації, час останньої активності, чи пройдено перше знайомство з продуктом, ваші налаштування та згоду на новини (з датою, якщо ви її дали). Supabase також зберігає дані входу, які надав Google: пошту, ім'я, фото й ідентифікатор Google.",
        'Простір. Простір — це місце для роботи самому або з командою. У ньому ми зберігаємо те, що ви й учасники туди внесли: файли та папки, завдання та їхні описи, теги, каталоги товарів, запуски реклами, акаунти й витрати по днях, проєкти Студії, запрошення, ролі учасників та історію дій.',
        "Тексти транскриптів. Коли ви транскрибуєте відео з простору, текст зберігається в просторі як файл і в базі, щоб працював пошук. Переклад транскрипту зберігається в базі. Переклад тексту, який ви транскрибували в застосунку на своєму комп'ютері поза простором, теж зберігається в базі й прив'язаний лише до вашого акаунта.",
        'Діалоги з помічником. Повідомлення помічнику, його відповіді й картки зберігаються в базі. Їх бачите лише ви. Діалог видаляється приблизно через 8 днів після останнього повідомлення.',
        'Чарунки й тарифи. Ми ведемо облік чарунок: скільки нараховано, списано й повернуто, на яку функцію. Для тарифів зберігаємо план, строк, кількість місць і історію змін.',
        'Чого ми не збираємо. Ми не просимо паспорт чи телефон. Платіжних даних у Soty немає: оплата відбувається поза продуктом. Сайт не має рекламних пікселів і сторонньої аналітики.'
      ]
    },
    {
      heading: 'Файли простору (сховище Soty)',
      paragraphs: [
        'Нові простори зберігають файли в сховищі Soty. Технічно це Cloudflare R2 — хмарне сховище компанії Cloudflare. Файли завантажуються в сховище й читаються з нього за тимчасовими посиланнями, які видає сервер Soty. Читання йде через адресу Soty на Cloudflare.',
        {
          lead: 'У сховищі лежать:',
          items: [
            'файли, які ви або учасники завантажили;',
            'мініатюри, кадри для перегляду й спрайти відео, які робить Soty;',
            'результати обробки: стиснені й зашиті відео, транскрипти;',
            'матеріали й результати Студії, якщо ви зберегли їх у простір;',
            'вкладення до завдань;',
            'відео каталогів товарів.'
          ]
        },
        'Однакові файли в одному просторі зберігаються один раз.',
        'Доступ до файлів мають учасники простору відповідно до своєї ролі. Сервер перевіряє роль перед кожною дією.',
        'Кошик. Видалений файл спершу йде в кошик простору. Згодом він видаляється назавжди. Можна видалити й одразу, без кошика, або очистити кошик. Файл, який ще використовує завдання, каталог чи запуск, лишається в кошику, доки його не перестануть використовувати.',
        'Видалення простору. Власник може видалити простір. Тоді з ним зникають файли в сховищі Soty, каталоги, завдання, запуски, акаунти, запрошення й історія. Soty видаляє файли зі сховища автоматично після видалення простору. Якщо в просторі є інші учасники, власник спершу передає права одному з них.',
        'Ліміт. За замовчуванням один простір має 25 ГБ. Адміністратор може змінити ліміт.'
      ]
    },
    {
      heading: "Обробка на вашому комп'ютері",
      paragraphs: [
        {
          lead: "Застосунок Soty для macOS і Windows працює на вашому комп'ютері. Він:",
          items: [
            'стискає відео й зашиває заставки;',
            'транскрибує мову у відео;',
            'рендерить відео зі Студії;',
            'скачує файли з простору для обробки й завантажує готовий результат назад, якщо ви працюєте в просторі.'
          ]
        },
        "Ці дії відбуваються на вашому комп'ютері. Відео для них не надсилається на сервери Soty. На сервер потрапляє тільки готовий результат, який ви зберігаєте в простір.",
        'Моделі розпізнавання мови. Коли модель для транскрибації потрібна вперше, застосунок скачує її з сайту Hugging Face. Hugging Face бачить ваш IP-адресу й сам запит на скачування. Ваших файлів він не отримує.',
        'Оновлення. Файли установки й оновлення Soty скачуються з GitHub. GitHub бачить ваш IP-адресу й запит на скачування.',
        "Журнал застосунку. Застосунок веде на вашому комп'ютері короткий технічний журнал: категорія події, код, час і кілька чисел. Шляхів, назв файлів, посилань, команд і текстів помилок у ньому немає. Сайт Soty пересилає цей журнал у нашу базу, щоб ми могли розібратися зі збоєм без вашої допомоги. Сервер ще раз перевіряє кожен запис і відкидає те, що не відповідає цим правилам. Записи журналу в базі видаляються через 30 днів."
      ]
    },
    {
      heading: 'Дії зі штучним інтелектом',
      paragraphs: [
        'Деякі функції Soty використовують моделі Claude компанії Anthropic. Вони працюють лише після натискання кнопки. Ціну в чарунках видно на кнопці ще до натискання.',
        {
          lead: 'Що передається:',
          items: [
            'Переклад транскрипту — текст транскрипту, розбитий на речення.',
            'Авто-вставки в Студії — фрази озвучки, ваш короткий коментар-побажання, назви папок і кліпів. Самі кліпи не передаються.',
            'Пошук вставок у готовому відео — невеликі кадри з відео, по одному на кожен шматок. Кадри не зберігаються.',
            'Помічник — ваші повідомлення й потрібні для відповіді дані запусків простору: назви, посилання, налаштування.'
          ]
        },
        'Запит іде через сервер Soty до Anthropic. Сервер Soty не зберігає вміст запиту. Він записує лише числа: модель, кількість токенів, вартість і тривалість. Результат (переклад, план вставок, відповідь помічника) зберігається в базі, щоб показати його вам і не списувати чарунки вдруге.',
        'Ми не використовуємо ваші дані, щоб навчати власні моделі.',
        'Контроль збоїв. Soty сам шукає збої в роботі продукту. Опис збою може передаватися моделі Claude, щоб скласти коротке пояснення для команди Soty. У такий опис потрапляють ідентифікатори, назви просторів і технічні ознаки збою. Пошта й імена людей вирізаються перед відправкою. Коротке повідомлення про збій, де може бути назва простору, приходить команді Soty в Telegram.'
      ]
    },
    {
      heading: 'Хто ще обробляє дані',
      paragraphs: [
        'Supabase — Акаунт, дані просторів, події аналітики, журнал застосунку, тексти транскриптів і перекладів, діалоги з помічником — Вхід, база даних, серверні функції, сховище старих картинок',
        'Google — Дані входу; для старих просторів — файли й папки, до яких дано доступ — Вхід через Google; файли старих просторів на Google Drive',
        'Cloudflare — Файли просторів, опубліковані картинки, відео й таблиці каталогів; технічні дані запитів (IP-адреса, браузер) — Сховище Soty (R2), роздача файлів за посиланнями, картинки й відео каталогів, хостинг сайту',
        'Anthropic — Те, що описано в розділі «Дії зі штучним інтелектом» — Дії зі штучним інтелектом',
        'Resend — Пошта отримувача, текст листа, назва простору — Службові листи: запрошення в простір і листи про тариф',
        'Telegram — Короткий опис збою; те, що ви самі напишете в Telegram — Повідомлення команді Soty про збої; контакт для підключення тарифу',
        'GitHub — IP-адреса й запит на скачування — Файли установки й оновлення застосунку',
        'Hugging Face — IP-адреса й запит на скачування — Моделі розпізнавання мови',
        'Ми не продаємо дані й не передаємо їх рекламним мережам.'
      ]
    },
    {
      heading: 'Хто в Soty має доступ',
      paragraphs: [
        {
          lead: 'Адміністратори Soty у панелі адміністрування бачать:',
          items: [
            "пошту, ім'я, мову, дати реєстрації й активності, стан акаунта, згоду на новини;",
            'тарифи просторів, власників, кількість місць, розмір використаного сховища, чарунки;',
            'версії застосунку й загальні цифри використання інструментів;',
            'звернення щодо тарифу та списки очікування;',
            'звіти про збої, де можуть бути назви просторів.'
          ]
        },
        'Адміністратор може заблокувати акаунт, видати чи змінити тариф, нарахувати чарунки й вивантажити список тих, хто погодився на новини.',
        'Технічний доступ. Люди, які розробляють і обслуговують Soty, мають технічний доступ до бази даних і сховища. Отже, технічно вони можуть відкрити дані й файли простору. Ми робимо це лише для підтримки на ваше прохання, щоб усунути збій, для безпеки або коли цього вимагає закон. Панель адміністрування не показує вміст файлів.',
        'Учасники простору бачать файли й дані простору відповідно до ролі, яку їм дав власник.'
      ]
    },
    {
      heading: 'Аналітика',
      paragraphs: [
        "Soty записує власні події в базу Supabase: вхід і вихід, відкриття розділів та інструментів, підключення застосунку, результати обробки (кількість файлів, розміри, відсоток економії, тривалість, категорія помилки), версії сайту й застосунку, мову, тип платформи. Події прив'язані до вашого акаунта, сеансу й встановлення застосунку.",
        'У подіях немає назв файлів і папок, шляхів, пошти, тексту транскриптів, вмісту файлів, токенів доступу. Сервер приймає лише заздалегідь дозволені поля й значення.',
        'Ми не використовуємо Google Analytics, рекламні пікселі чи сторонні трекери. Ми не записуємо IP-адресу в події.'
      ]
    },
    {
      heading: 'Публічні посилання',
      paragraphs: [
        'Посилання на файл. Учасник простору може скопіювати посилання на файл. Хто має посилання, може переглянути й скачати цей один файл без входу. Посилання діє, доки файл не перенесено в кошик чи не видалено, або доки простір активний. Окремої кнопки «закрити посилання» зараз немає. Щоб закрити доступ, приберіть файл у кошик.',
        'Каталоги товарів. Каталог створюють для рекламних майданчиків, тому його таблиця, картинки й відео доступні за посиланням без входу. Для каталогу в сховищі Soty таблиця — це файл CSV на адресі Soty. Посилання не містять назв файлів, папок чи простору. Копії видаляються, коли каталог видалено, відео замінено, публікацію вимкнено або простір видалено.',
        'Що не можна відкликати. Якщо хтось уже скачав файл або майданчик зберіг копію в себе, Soty не може це повернути.'
      ]
    },
    {
      heading: 'Строки зберігання й видалення',
      paragraphs: [
        'Акаунт і профіль — Доки акаунт існує',
        'Файли й дані простору — Доки простір існує; файли в кошику — до остаточного видалення з кошика',
        'Діалоги з помічником — Близько 8 днів після останнього повідомлення',
        'Результати дій ШІ й переклади — Доки існує простір або акаунт; невдалі спроби перекладу — 7 днів',
        'Журнал застосунку в базі — 30 днів',
        'Простір після призупинення тарифу — Дані призупиненого простору ми зберігаємо. Якщо вирішимо видаляти їх після певного строку, попередимо листом щонайменше за 30 днів.',
        {
          lead: 'Видалення акаунта. Зараз кнопки видалення в Soty немає. Напишіть у підтримку, і ми видалимо акаунт. Якщо ви власник простору з іншими учасниками, спершу передайте права власника або видаліть простір. Після видалення:',
          items: [
            'зникають акаунт і профіль, членство в просторах, ваші діалоги з помічником, особисті переклади й облік чарунок;',
            "події аналітики втрачають прив'язку до вас;",
            "в історії дій простору лишається ваше ім'я в тих записах, які ви зробили, щоб історія простору була цілою."
          ]
        }
      ]
    },
    {
      heading: 'Новини й службові листи',
      paragraphs: [
        'Галочка «новини» вимкнена за замовчуванням. Вона не потрібна для роботи Soty. Змінити її можна на сторінці «Акаунт». Вхід через Google не є згодою на новини. Зараз Soty не надсилає листів з новинами.',
        {
          lead: 'Службові листи надходять без окремої згоди, бо без них простір не працює як слід:',
          items: [
            'запрошення в простір;',
            'листи про тариф: що строк скоро закінчиться, що він закінчився, що простір призупинено, що тариф підключено чи продовжено, нагадування від учасника власнику.'
          ]
        }
      ]
    },
    {
      heading: 'Ваші права й вибір',
      paragraphs: [
        {
          lead: 'Ви можете:',
          items: [
            "змінити ім'я, мову й згоду на новини на сторінці «Акаунт»;",
            'скачати свої файли з простору;',
            'видалити файли, каталоги, посилання (через кошик) і простір;',
            'попросити копію даних про вас, виправлення чи видалення — листом у підтримку;',
            'попросити видалити акаунт — листом у підтримку.'
          ]
        },
        'Залежно від країни у вас можуть бути й інші права, зокрема право поскаржитися до органу із захисту даних.'
      ]
    },
    {
      id: 'google-drive',
      heading: 'Старі простори на Google Drive',
      paragraphs: [
        'Раніше простір міг зберігати файли в Google Drive. Нові простори на Google Drive створити не можна. Цей розділ стосується просторів, які вже підключені до Google Drive.',
        'Простір — це місце для ваших креативів, завдань і акаунтів, де ви працюєте самі або з людьми, яких запросили. Власник такого простору підключив до нього Google Drive. Soty просить у Google лише дозвіл drive.file: доступ до папок і файлів, які власник вибирає у власному вікні вибору Google, та до файлів, створених Soty. Доступу до решти вашого Google Drive Soty не запитує.',
        "Soty використовує цей доступ, щоб підтримувати каталог вибраних папок в актуальному стані, а на запит уповноваженого учасника простору — показувати, скачувати, завантажувати, перейменовувати, копіювати й переміщувати файли, створювати папки, створювати каталоги товарів як Google-таблиці та переносити об'єкти до кошика Google Drive і назад. Коли учасник ділиться файлом за посиланням або створює каталог товарів, Soty вмикає для цього файла доступ «усі, хто має посилання, можуть переглядати» — а для каталогу також для самої таблиці, її відео та картинок, які вона використовує, бо рекламна платформа, для якої зроблено каталог, читає їх за посиланням. Soty обмежує ці дії вибраними папками й перед кожною операцією перевіряє дозволи учасника в Soty. Ролі Soty не змінюють дозволи, надані безпосередньо в Google Drive.",
        "Частина цієї роботи триває й тоді, коли Soty ні в кого не відкритий, і лише для функцій, які увімкнув учасник простору: Soty тримає каталог вибраних папок у відповідності з Google Drive; каталог товарів з увімкненим оновленням за розкладом переписується за цим розкладом, а перезашита копія його відео створюється — застосунком Soty на комп'ютері учасника, у якого відкритий Soty і є право обробляти, — в папці «Restitched», яку Soty створює всередині папки простору, а копія, яку вона замінює, — тимчасовий файл, зроблений самим Soty, — видаляється; а коли відео видалено, файли, які Soty сам зробив із нього — транскрипт і каталоги товарів, — через добу переносяться до кошика Google Drive, а тимчасові перезашиті копії видаляються. Файл, який Soty не створював, він сам ніколи не видаляє й не переносить до кошика.",
        'Коли учасник публікує картинки каталогу або вмикає для каталогу «Копіювати відео в R2», Soty копіює ці картинки чи готове відео з Google Drive у сховище Cloudflare R2. Копії доступні за посиланням, у якому немає назви файлу, папки чи даних простору. Зберігається лише актуальна версія відео. Копія прибирається, коли опцію вимкнено, каталог остаточно видалено або простір видалено. Прибирання джерела чи вихід із простору не відкликають уже видані посилання на картинки.',
        "Довготривалий ключ доступу до Google Drive підключеного акаунта зберігається зашифрованим у сховищі секретів Supabase (Supabase Vault). Короткочасні ключі доступу використовують лише серверні функції Soty. Облікові дані Google ніколи не передаються іншим учасникам простору, браузеру, застосунку Soty на комп'ютері, продуктовій аналітиці чи журналам застосунку. Для явно запущеної обробки на комп'ютері застосунок Soty отримує лише короткочасний дозвіл на передачу конкретного файла й ніколи не отримує облікових даних Google.",
        "Soty зберігає пошту підключеного акаунта та дані про файли й папки, потрібні для каталогу простору: ідентифікатори Google Drive, назви, типи, зв'язки з батьківськими папками, розміри, час створення й зміни, дозволені дії, стан синхронізації й історію операцій. Уповноважені учасники простору бачать дані каталогу та вміст файлів відповідно до своїх дозволів у Soty. Вміст файлів залишається в Google Drive і передається через Soty лише для запитаного перегляду, скачування, редагування, завантаження чи обробки.",
        'Soty використовує дані користувача Google лише для описаних вище функцій просторів. Soty не продає дані користувача Google, не використовує їх для реклами й не використовує для розробки, покращення чи навчання узагальнених моделей штучного інтелекту або машинного навчання. Люди в Soty не читають дані користувача Google, окрім як з вашого дозволу для підтримки, з міркувань безпеки або коли цього вимагає закон. Використання та передавання в інші застосунки інформації, отриманої Soty від API Google, відповідає Google API Services User Data Policy, зокрема вимогам Limited Use.',
        "Власник простору може від'єднати або замінити папку Google Drive. Від'єднання видаляє збережений ключ доступу Google, коли його більше не використовує інше активне підключення, і не видаляє файли з Google Drive. Збережені дані каталогу, записи про походження файлів і журнал дій можуть залишатися після від'єднання, щоб зберегти історію простору й можливість відновлення. Щоб попросити про видалення цих даних, зверніться до підтримки Soty; можуть діяти обов'язкові строки зберігання для безпеки чи згідно із законом.",
        "Коли Soty видаляє об'єкт на Google Drive, він переноситься до кошика Google Drive, а не стирається назавжди; остаточне видалення й відновлення визначаються правилами Google Drive та прямими діями користувача. Єдиний виняток — тимчасова перезашита копія відео, яку Soty сам робить для оновлення каталогу за розкладом: коли її замінює наступна копія, стара видаляється одразу, бо це робочий файл, який ніхто не відкриває."
      ]
    },
    {
      heading: 'Зміни політики',
      paragraphs: [
        "Soty розвивається. Функції з'являються, змінюються й зникають. Коли змінюється те, які дані ми збираємо чи кому передаємо, ми оновлюємо цю політику й дату вгорі. Про суттєві зміни повідомимо в продукті або листом до того, як вони почнуть діяти."
      ]
    },
    {
      heading: 'Контакт',
      paragraphs: ['З питань приватності пишіть у підтримку Soty на пошту, вказану нижче.']
    }
  ]
};

export const terms: Record<Language, LegalSection[]> = {
  en: [
    {
      heading: 'What Soty is',
      paragraphs: [
        'Soty is a website and an app for macOS and Windows for media buyers. In Soty you can compress videos, stitch intros and end cards, transcribe speech, edit in Studio, and work with a team in a space: files, tasks, members, product catalogs, ad launches, ad accounts.',
        'In these terms "we" means Soty and "you" means the person using Soty.',
        'By signing in to Soty you accept these terms and the Privacy Policy. If you do not accept them, do not use Soty.'
      ]
    },
    {
      heading: 'Account and age',
      paragraphs: [
        'You can sign in only with a Google account. You are responsible for what happens in your account and for keeping your Google account secure.',
        'Soty is intended for adults.',
        'If you use Soty on behalf of a company or a team, you confirm that you are allowed to do so.'
      ]
    },
    {
      heading: 'Tariffs and credits',
      paragraphs: [
        'Tariffs. A space works when a tariff is connected to it. The tariff sets how many people can work in the space. The list of tariffs and prices is shown in the product. Soty support connects a tariff after you contact it: there is no self-service payment in the product.',
        'A tariff runs to the end of the last day of its term, Kyiv time. A few days before the end Soty warns the owner in the product and by email. After the term ends the space keeps working for 3 more days. Then it is suspended.',
        'If the owner deletes a space, a paid tariff does not expire: it moves to the next space the owner creates.',
        'Storage. A space has a storage limit: 25 GB by default. When the limit is reached, new files cannot be uploaded until you make room.',
        'Credits. Credits are internal units for AI actions. Everyone gets daily credits. Unused daily credits do not carry over to the next day. An administrator can grant bonus credits: they do not expire and are spent after the daily ones. The price of an action in credits is shown on the button before you press it, and exactly that price is charged. If the action fails, the credits are returned. Credits cannot be sold, exchanged for money or transferred to another person. Soty has an overall monthly limit on AI spending: when it is reached, AI actions are unavailable until the next month.'
      ]
    },
    {
      heading: 'Payment and refunds',
      paragraphs: [
        'Payment is manual for now. Write to us — we will connect the tariff and send payment details. A tariff is connected once payment is confirmed.',
        'If the tariff did not suit you, write to us. While payment is manual, we decide on each refund request individually.',
        'To ask for a refund, write to support.'
      ]
    },
    {
      heading: 'Suspension, cancellation and what happens to your data',
      paragraphs: [
        "Suspension. When a tariff has ended and the 3 extra days have passed, the space is suspended. Members cannot work in it, the space's background work stops, and invitations do not work. Files, tasks and other space data are kept. When the tariff is renewed, the space opens as it was.",
        'We keep the data of a suspended space. If we decide to delete it after a certain period, we will warn you by email at least 30 days before..',
        'Cancellation. To stop a tariff, simply do not pay for the next period. To delete a space at once, the owner can do so in the space settings. Deleting a space cannot be undone: files in Soty storage, catalogs, tasks, launches, ad accounts and history will be gone. Download what you need beforehand.',
        'Deleting your account. At the moment an account is deleted on request by email to support. What happens to the data is described in the Privacy Policy.'
      ]
    },
    {
      heading: 'Your files and your rights to them',
      paragraphs: [
        'Your files and data belong to you. Soty does not gain ownership of them.',
        'You allow us to store, copy, process, display and transfer your files and data only as far as needed for Soty to work: to show a file to space members, make a thumbnail, translate a transcript, publish a catalog on your command, and so on. This permission lasts while the files are in Soty and, for published items, while they stay published.',
        'You confirm that you hold the rights to the files you upload, process or publish, including the rights of the people who appear in them.',
        'We do not review your files in advance. But we may remove access to content if we receive a well-founded complaint or the law requires it.'
      ]
    },
    {
      heading: 'Rules of use',
      paragraphs: [
        {
          lead: 'Use Soty lawfully. You must not:',
          items: [
            'infringe copyright, image rights, trademarks or other rights of people and companies;',
            'spread harmful content: malware, fraud, material that exploits children, calls to violence, other unlawful content;',
            'use Soty to get around the checks, moderation or limits of the advertising platforms and services you work with;',
            "interfere with Soty, try to reach other people's spaces and data, overload the service, or take the app apart to get around its limits;",
            'resell access to Soty without our consent.'
          ]
        },
        'You alone are responsible for following the rules of the advertising platforms and services you work with through Soty or alongside it. Soty is not part of those platforms and does not guarantee that your ads, catalogs or accounts will pass their checks.'
      ]
    },
    {
      heading: 'Processing on your computer and results',
      paragraphs: [
        'The Soty app compresses, stitches, transcribes and renders videos on your computer. The result depends on the source files, codecs, computer and settings you choose. Estimates of size, time or quality are not guarantees.',
        'Check the finished result. Keep your originals until you are sure the result suits you. Compression can replace the source file if you set it up that way.',
        'The app downloads speech recognition models from Hugging Face and updates from GitHub. This needs an internet connection.'
      ]
    },
    {
      heading: 'AI actions',
      paragraphs: [
        'Some features use Claude models from Anthropic: transcript translation, auto inserts, finding inserts, the assistant. What exactly is sent is described in the Privacy Policy.',
        'AI output can be inaccurate, incomplete or unsuitable. Check it before you use it in ads or publish it. You are responsible for how you use the output.',
        'An AI action starts only after you press the button with its price. Do not send data into these features that may not be shared with a third party.'
      ]
    },
    {
      heading: 'Public links and catalogs',
      paragraphs: [
        'File links and product catalogs open without signing in. Anyone with the link can see the file. Sharing a link is your choice and your responsibility.',
        'A product catalog is made for advertising platforms. Its feed, pictures and videos are available by link. Publish only what you have the right to show publicly.',
        'Soty cannot recall copies someone has already downloaded or a platform has kept.'
      ]
    },
    {
      heading: 'Availability and product changes',
      paragraphs: [
        'Soty is developing. We add, change and remove features. Some features are marked as beta testing: they may be unstable. Interruptions, failures and loss of unsaved changes are possible.',
        'We try to keep Soty running without interruptions, but we do not promise it. We will give advance notice of significant changes that affect paid features.',
        'We are not obliged to keep backups of your files for you. Keep your own copies of anything important.'
      ]
    },
    {
      heading: 'Liability',
      paragraphs: [
        'Soty is provided "as is". We do not guarantee that Soty fits your particular purpose, works without errors, or that processing or AI results will be correct.',
        {
          lead: 'We are not liable for:',
          items: [
            'decisions of advertising platforms: account bans, rejected ads or catalogs;',
            'lost profit, ad spend and other indirect losses;',
            'losses caused by members of your space or by people you shared a link with;',
            'interruptions of the services Soty depends on: Google, Cloudflare, Supabase, Anthropic and others.'
          ]
        },
        'These limits do not apply where the law does not allow them, and do not take away rights the law does not allow you to lose.'
      ]
    },
    {
      heading: 'Termination',
      paragraphs: [
        'You can stop using Soty at any time and ask us to delete your account.',
        'We may block an account or suspend access to a space if you break these terms or the law, or if security requires it. Where possible, we will warn you in advance and explain why. If we end access through no fault of yours, we will refund the unused part of your payment.'
      ]
    },
    {
      heading: 'Changes to these terms',
      paragraphs: [
        'We may change these terms when the product or the law changes. We publish the new version on this page with a new date. We will announce significant changes in the product or by email before they take effect. If you keep using Soty after that, you accept the new terms.'
      ]
    },
    {
      heading: 'Contact',
      paragraphs: [
        'Write to the support email below. To connect a tariff you can also use Telegram; the link is in the product.'
      ]
    }
  ],
  uk: [
    {
      heading: 'Що таке Soty',
      paragraphs: [
        'Soty — це сайт і застосунок для macOS і Windows для медіабаєрів. У Soty можна стискати відео, зашивати заставки, транскрибувати мову, монтувати в Студії, працювати з командою в просторі: файли, завдання, учасники, каталоги товарів, запуски реклами, акаунти.',
        'У цих умовах «ми» — це Soty, «ви» — людина, яка користується Soty.',
        'Коли ви входите в Soty, ви погоджуєтеся з цими умовами й Політикою приватності. Якщо ви не згодні, не користуйтеся Soty.'
      ]
    },
    {
      heading: 'Акаунт і вік',
      paragraphs: [
        'Увійти можна лише через обліковий запис Google. Ви відповідаєте за те, що відбувається у вашому акаунті, і за безпеку свого облікового запису Google.',
        'Soty призначений для повнолітніх.',
        'Якщо ви користуєтеся Soty від імені компанії чи команди, ви підтверджуєте, що маєте на це право.'
      ]
    },
    {
      heading: 'Тарифи й чарунки',
      paragraphs: [
        'Тарифи. Простір працює, коли до нього підключено тариф. Тариф визначає, скільки людей може працювати в просторі. Перелік тарифів і ціни показано в продукті. Тариф підключає підтримка Soty після вашого звернення: в продукті немає самостійної оплати.',
        'Тариф діє до кінця останнього дня строку за київським часом. За кілька днів до кінця Soty попереджає власника в продукті й листом. Після кінця строку простір працює ще 3 дні. Потім його призупинено.',
        'Якщо власник видаляє простір, оплачений тариф не згорає: він переходить на наступний простір, який власник створить.',
        'Сховище. Простір має ліміт сховища: за замовчуванням 25 ГБ. Коли ліміт вичерпано, нові файли не завантажуються, доки ви не звільните місце.',
        'Чарунки. Чарунки — це внутрішні одиниці для дій зі штучним інтелектом. Кожен отримує щоденні чарунки. Невикористані щоденні чарунки не переносяться на наступний день. Адміністратор може нарахувати бонусні чарунки: вони не згорають і витрачаються після щоденних. Ціну дії в чарунках видно на кнопці до натискання, і списується саме вона. Якщо дія не вдалася, чарунки повертаються. Чарунки не можна продати, обміняти на гроші чи передати іншій людині. Soty має загальний місячний ліміт витрат на ШІ: коли його вичерпано, дії зі ШІ стають недоступні до наступного місяця.'
      ]
    },
    {
      heading: 'Оплата й повернення',
      paragraphs: [
        'Оплата поки вручну. Напишіть нам — ми підключимо тариф і надішлемо реквізити. Тариф підключається після того, як оплату підтверджено.',
        'Якщо тариф вам не підійшов, напишіть нам. Доки оплата ручна, рішення про повернення ми ухвалюємо за кожним зверненням окремо.',
        'Щоб попросити повернення, напишіть у підтримку.'
      ]
    },
    {
      heading: 'Призупинення, скасування і що буде з даними',
      paragraphs: [
        'Призупинення. Коли тариф закінчився і минули 3 додаткові дні, простір призупиняється. Учасники не можуть у ньому працювати, фонова робота простору зупиняється, запрошення не діють. Файли, завдання й інші дані простору зберігаються. Коли тариф продовжать, простір відкриється таким, як був.',
        'Дані призупиненого простору ми зберігаємо. Якщо вирішимо видаляти їх після певного строку, попередимо листом щонайменше за 30 днів..',
        'Скасування. Щоб не продовжувати тариф, просто не оплачуйте наступний період. Щоб видалити простір одразу, власник може зробити це в налаштуваннях простору. Видалення простору не можна скасувати: файли в сховищі Soty, каталоги, завдання, запуски, акаунти й історія зникнуть. Скачайте потрібне заздалегідь.',
        'Видалення акаунта. Зараз акаунт видаляють за листом у підтримку. Що при цьому відбувається з даними, описано в Політиці приватності.'
      ]
    },
    {
      heading: 'Ваші файли й права на них',
      paragraphs: [
        'Ваші файли й дані належать вам. Soty не отримує на них прав власності.',
        'Ви даєте нам дозвіл зберігати, копіювати, обробляти, показувати й передавати ваші файли й дані лише настільки, наскільки це потрібно, щоб Soty працював: показав файл учасникам простору, зробив мініатюру, переклав транскрипт, опублікував каталог за вашою командою тощо. Дозвіл діє, доки файли лежать у Soty, і для опублікованого — доки діє публікація.',
        'Ви підтверджуєте, що маєте права на файли, які завантажуєте, обробляєте чи публікуєте, і на людей, які в них знято.',
        'Ми не перевіряємо вміст ваших файлів заздалегідь. Але можемо прибрати доступ до вмісту, якщо отримаємо обґрунтовану скаргу або якщо цього вимагає закон.'
      ]
    },
    {
      heading: 'Правила використання',
      paragraphs: [
        {
          lead: 'Користуйтеся Soty законно. Заборонено:',
          items: [
            'порушувати авторські права, права на зображення, торговельні марки й інші права людей і компаній;',
            'поширювати шкідливе: шкідливі програми, шахрайство, матеріали, що експлуатують дітей, заклики до насильства, інший незаконний вміст;',
            'використовувати Soty, щоб обходити перевірки, модерацію чи обмеження рекламних майданчиків і сервісів, з якими ви працюєте;',
            'втручатися в роботу Soty, шукати доступ до чужих просторів і даних, перевантажувати сервіс, розбирати застосунок, щоб обійти обмеження;',
            'перепродувати доступ до Soty без нашої згоди.'
          ]
        },
        'Ви самі відповідаєте за дотримання правил рекламних майданчиків і сервісів, з якими працюєте через Soty або разом із Soty. Soty не є частиною цих майданчиків і не гарантує, що ваша реклама, каталог чи акаунт пройдуть їхні перевірки.'
      ]
    },
    {
      heading: "Обробка на комп'ютері й результати",
      paragraphs: [
        "Застосунок Soty стискає, зашиває, транскрибує й рендерить відео на вашому комп'ютері. Результат залежить від вихідних файлів, кодеків, комп'ютера й вибраних налаштувань. Оцінки розміру, часу чи якості — не гарантія.",
        'Перевіряйте готовий результат. Зберігайте оригінали, доки не переконаєтеся, що результат вам підходить. Стиснення може замінити вихідний файл, якщо ви так налаштували.',
        'Застосунок скачує моделі розпізнавання мови з Hugging Face, а оновлення — з GitHub. Для цього потрібен інтернет.'
      ]
    },
    {
      heading: 'Дії зі ШІ',
      paragraphs: [
        'Деякі функції використовують моделі Claude компанії Anthropic: переклад транскрипту, авто-вставки, пошук вставок, помічник. Що саме передається, описано в Політиці приватності.',
        'Результат ШІ може бути неточним, неповним чи недоречним. Перевіряйте його, перш ніж використовувати в рекламі чи публікувати. Ви відповідаєте за те, як використовуєте результат.',
        'Дія зі ШІ починається лише після натискання кнопки з ціною. Не надсилайте в ці функції дані, які не можна передавати третій стороні.'
      ]
    },
    {
      heading: 'Публічні посилання й каталоги',
      paragraphs: [
        'Посилання на файл і каталог товарів відкриваються без входу. Хто має посилання, той бачить файл. Ділитися посиланням — ваш вибір і ваша відповідальність.',
        'Каталог товарів роблять для рекламних майданчиків. Його таблиця, картинки й відео доступні за посиланням. Публікуйте лише те, що маєте право показувати публічно.',
        'Soty не може відкликати копії, які хтось уже скачав або зберіг майданчик.'
      ]
    },
    {
      heading: 'Доступність і зміни продукту',
      paragraphs: [
        'Soty розвивається. Ми додаємо, змінюємо й прибираємо функції. Деякі функції позначено як бета-тестування: вони можуть працювати нестабільно. Можливі перерви в роботі, збої й втрата незбережених змін.',
        'Ми намагаємося, щоб Soty працював без перерв, але не обіцяємо цього. Про суттєві зміни, які стосуються платних функцій, ми попередимо заздалегідь.',
        "Ми не зобов'язані зберігати резервні копії ваших файлів для вас. Тримайте власні копії важливого."
      ]
    },
    {
      heading: 'Відповідальність',
      paragraphs: [
        'Soty надається «як є». Ми не гарантуємо, що Soty підійде для вашої конкретної мети, працюватиме без помилок чи що результат обробки або ШІ буде правильним.',
        {
          lead: 'Ми не відповідаємо за:',
          items: [
            'рішення рекламних майданчиків: блокування акаунтів, відхилення реклами чи каталогів;',
            'втрачений прибуток, витрати на рекламу й інші непрямі збитки;',
            'збитки через дії учасників вашого простору чи людей, з якими ви поділилися посиланням;',
            'перерви в роботі сервісів, від яких залежить Soty: Google, Cloudflare, Supabase, Anthropic та інших.'
          ]
        },
        'Ці обмеження не діють там, де закон їх не дозволяє, і не обмежують ваших прав, яких закон не дозволяє позбавити.'
      ]
    },
    {
      heading: 'Припинення',
      paragraphs: [
        'Ви можете припинити користуватися Soty будь-коли й попросити видалити акаунт.',
        'Ми можемо заблокувати акаунт або призупинити доступ до простору, якщо ви порушуєте ці умови чи закон, або якщо це потрібно для безпеки. Якщо можливо, ми попередимо заздалегідь і пояснимо причину. Якщо ми припиняємо доступ без вашої провини, ми повернемо невикористану частину оплати.'
      ]
    },
    {
      heading: 'Зміни умов',
      paragraphs: [
        'Ми можемо змінювати ці умови, коли змінюється продукт або закон. Нову версію ми публікуємо на цій сторінці з новою датою. Про суттєві зміни повідомимо в продукті або листом до того, як вони почнуть діяти. Якщо ви користуєтеся Soty після цього, ви погоджуєтеся з новими умовами.'
      ]
    },
    {
      heading: 'Контакт',
      paragraphs: [
        'Пишіть на пошту, вказану нижче. Щодо підключення тарифу — також у Telegram, посилання є в продукті.'
      ]
    }
  ]
};
