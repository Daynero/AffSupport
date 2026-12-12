# v1.8.3

## Що нового

- Власний шаблон назви каталогу: у налаштуваннях назви є перемикач «Моя / Простору». Ваш шаблон діє у ваших запусках і швидких каталогах.
- Soty пам'ятає вашу кількість товарів і час «Додати відео пізніше» — окремо для кожного простору.
- Оновлення каталогу: рядок пише «Перезашиваємо відео · N з M», тож видно, як рухається робота.
- Ручне оновлення каталогу з кількох креативів у сховищі Soty тепер замінює відео в кожному з них свіжою перезашивкою. Каталог з одного відео перезашивається й тоді, коли оновлення додає товари.
- Якщо комп'ютер не відповідає, каталог прямо пише «Відео не оновлено — комп'ютер не відповідає» й радить відкрити Soty.
- Запуск або швидкий каталог у сховищі Soty, чий комп'ютер мовчить 30 хвилин, зупиняється з поясненням. «Повторити» продовжує з того самого місця. Раніше Soty чекав тиждень.
- Якщо фонова робота заблокована, стан простору пише «Потрібна увага» й показує, що зробити.
- Якщо ви й інша людина змінили те саме поле запуску, Soty зберігає ваше значення й каже про це одним рядком.
- У редакторі назви кнопка «Поставити номер після «_v»» виправляє шаблон одним натиском.
- Пункт «Варіації відео» прибрано з меню каталогу. Кількість варіацій задається в налаштуваннях оновлення.

## Виправлення

- Фонова робота простору більше не зупиняється назавжди після одного збою сховища чи мережі.
- Фонова перезашивка в сховищі Soty знову отримує обрані картинки. Раніше вона падала, якщо картинки ще не було на комп'ютері.
- Зашивка більше не відмовляє через те, що звук відео й вставок різного формату.
- Перезашивка більше не бере дані про одне відео для іншого, через що вона падала або зависала.
- Приховані службові файли з архівів Mac більше не потрапляють у картинки для перезашивки. Анімовану чи пошкоджену картинку Soty називає причиною одразу.
- Оновлення каталогу більше не зависає днями: воно завершується з результатом або причиною, а розклад іде далі. Збій в одному просторі не зупиняє інші.
- «Результат ще не підтверджено» у сховищі Soty тепер з'ясовується саме.
- Оновлення каталогу може додати до 2 500 товарів. Раніше понад 50 закінчувалося помилкою.
- Застрягла відкладена публікація повторюється сама.
- «Зберегти» з вимкненим відкладенням більше не призупиняє публікацію відео. Призупинену публікацію видно в рядку каталогу, її можна відновити.
- Каталог, створений із перезашивкою, має її ввімкненою і в налаштуваннях оновлення.
- Запуск із каталогом не зупиняється, якщо картинки тимчасово недоступні: пише «Чекаємо картинки…» й продовжує сам.
- Після призначення РК чи копіювання запуск зберігається й закривається без помилки «змінився в іншій сесії».
- Прогрес запуску більше не пише «Статус не підтверджено», поки робота йде.
- Видалений запуск не відкривається за старим посиланням.
- Назви кампаній під час генерації відповідають шаблону простору.
- Новий запуск бере вашу тривалість зашивки і в просторі без стандартних налаштувань.
- Скасування швидкого запуску, відкритого із завдання, повертає в це завдання.
- Швидкі каталоги: налаштування зберігаються одразу, новий пакет починається з чистої форми, видалені каталоги так і позначені.
- Пошук не губить літери під час швидкого набору, а попередження про незаповнені поля зникає, коли їх виправлено.
- У сховищі Soty папки з картинками для перезашивки мають обкладинки, а відеомініатюра, що не завантажилась, пробує ще раз.

# v1.8.2

## Що нового

- Якщо Soty на комп'ютері закрита, запуск і рядок каталогу пишуть «Чекає ваш комп'ютер — відкрийте Soty, продовжимо самі». Сон комп'ютера не витрачає спроби, а відкладене відео доганяється, коли комп'ютер повернувся.
- Запуск чи пакет швидких каталогів, що тиждень чекав комп'ютер, зупиняється з причиною «тиждень без комп'ютера» і лишається в історії.
- Одне відео можна вставити одразу в кілька каталогів; ⌘↵ запускає звідусіль.
- «Обрати з простору»: креатив вибирається кліком по будь-якому місцю плитки, можна вибрати кілька.
- Попередній перегляд назви каталогу показує ту саму назву, що створиться за шаблоном простору. Редактор шаблону попереджає, якщо номер варіації стоїть не після «_v».
- Soty пам'ятає обрану тривалість зашивки.

## Швидкість

- Запуски в просторах сховища Soty — приблизно в 4 рази швидше: копії відео робляться разом, і жоден етап не чекає хвилинного таймера. Запуск на три каталоги — близько 80 секунд замість 5 хвилин, пакет із 10 швидких каталогів — близько 5 секунд.
- Відео в сховищі Soty копіюється всередині сховища, без повторного вивантаження: близько 35 секунд замість кількох хвилин.
- Перезашивка: Soty робить до трьох варіацій одночасно і читає відео зі сховища один раз. П'ять варіацій одного відео — близько 3,5 хвилини замість 8.
- Перезашивка: тіло відео копіюється, а не перекодовується зайвий раз. Тіло першої варіації готове за 3–8 секунд замість 27–53.
- Менеджер каталогів відкривається приблизно за 1 секунду замість 7–18.

## Виправлення

- Ручне оновлення каталогу в сховищі Soty бере відео з перезашивки. Каталог із кількох відео або з кількома варіаціями більше не робить марну перезашивку.
- Швидкий каталог у сховищі Soty з кількох креативів створюється; запуск понад 400 товарів більше не падає.
- Картинки з пулу видаються без тайм-ауту.
- Фонова робота не зупиняється на годину, якщо відповідь сервера загубилась. Перезапуск Soty посеред пакета не витрачає спроби перезашивки.
- Після «Застосувати» налаштування офера товари діляться між креативами під нову кількість. Помилка пояснює, що саме не так, замість «Перевірте поля: Креатив».
- «Зберегти для офера» перевіряє, що примітки справді збереглись, і показує помилку під кнопками. Згорнуті «Примітки» показують кількість.
- Вікно налаштувань оновлення каталогу: помітна кнопка «Зберегти налаштування», «Скасувати» поруч. Незбережена чернетка «Варіацій відео» не лишає помилки в рядку каталогу.
- Підказка «Варіацій відео — усього»; кнопка видалення швидкого каталогу — смітничок; зрозуміла помилка, коли відео для сховища Soty не MP4.
- Скасування швидкого запуску з Провідника повертає в Провідник.

## Mac і Windows

- Mac з Apple silicon: Soty працює з macOS 13.5. Раніше інструменти обробки відео вимагали macOS 15.5.
- Автооновлення на Mac: оновлення більше не застрягає, якщо Soty саме виконує фонову роботу, і не блокує нову роботу після невдалої спроби.
- Windows: інсталятор більше не скасовує оновлення через те, що фоновий агент Soty ще не закрився.

# v1.8.1

- Простори тепер у сховищі Soty, без Google Диска. Кожен наявний простір скопійовано в новий з позначкою «(R2)»: файли, папки, завдання, акаунти, запуски й учасники. Старі простори на Google Диску працюють як раніше, але нових можливостей там не буде; банер угорі веде в «(R2)».
- Кожна людина може мати один простір у сховищі Soty на 25 ГБ. Більше — за домовленістю.
- Швидкі каталоги: до 2 500 товарів у каталозі, поділ рядка по креативах, таймер створення, зелені позначки скопійованих посилань, видалення всього пакета з картки. 8 каталогів по 2 500 товарів створюються приблизно за 2 хвилини.
- Таблиця каталогу в Soty: правка назви, опису, ціни, посилання, картинки й ID; по 100 товарів на сторінці. Наступне оновлення каталогу перезаписує ручні правки.
- «Своє число» товарів за оновлення — будь-яке до межі каталогу: 2 500 у сховищі Soty, 400 у просторах на Google Диску.
- Запуски з Провідника: виділіть креативи → «Створити запуск» → «Швидкий» або «Детальний».
- Якщо Soty на комп'ютері старий, простір прямо пише «Оновіть Soty» з кнопкою завантаження. Втрачений дозвіл на фонову роботу Soty відновлює сам.
- Фонова робота більше не зберігає довгий ключ у Keychain, через що на Mac вона зрідка зупинялась.

# v1.8.0

- Швидкі каталоги: кілька каталогів одразу, рядок таблиці — один каталог. Готові копії відео з'являються за секунди, нові відео — приблизно за хвилину. Кожен рядок можна скасувати окремо.
- Назви запусків за шаблоном: збери назву зі змінних (каталог, дата, номер) або впиши її рядком; «{» відкриває список змінних. Конфлікт назв видно одразу.
- Скасування й видалення запуску відбуваються одразу, без очікування прибирання.
- Простори на сховищі Soty — пілот для окремих акаунтів: файли зберігаються без Google Диска, шкала пам'яті показує, що займає місце.
- Каталог у попередній теці Google Диска тепер можна прибрати з Soty.
- «Перевірити зараз» більше не каже «Останнє сканування не вдалося», поки сканування просто чекає своєї черги.
- Фонова робота більше не обривається вночі: поки йде робота, Soty не дає комп'ютеру заснути. Це можна вимкнути в панелі навантаження.
- Короткий збій мережі більше не зупиняє фонову роботу: Soty чекає зв'язку й продовжує з того місця. Повідомлення кажуть справжню причину, а не «Drive недоступний».
- Фоновий дозвіл більше не відкликається сам по собі після оновлення ключа й відновлюється, навіть якщо ви виходили з акаунта.
- Soty працює і без програми на комп'ютері: сайт доступний повністю, а дії, яким потрібен комп'ютер, позначені й пояснені.
- Мініатюри, що застрягли через зміну опису файлу на Google Диску, з'являються самі.
- Збережені налаштування офера більше не ставлять запуску минулу дату.
- Неактивна кнопка «Видалити запуск» пояснює, що спершу треба скасувати генерацію.
- Довгі меню на невеликих екранах прокручуються й не обрізають останні дії.

# v1.7.2

- Запуск із перезашивкою більше не падає з «Файл змінився», якщо Google Диск лише підняв версію картинки, а сама картинка та сама. Якщо джерело справді змінилося, запуск зупиняється й прямо про це каже.
- Скасований запуск більше не висить у «Прибираємо після скасування», і його можна видалити.
- Пошук файлів у великих просторах знову швидкий і більше не обривається по таймауту.
- Тестувальникам next: якщо 1.7.0 або 1.7.1 не оновився сам, поставте 1.7.2 один раз інсталятором із сайту. Далі оновлення підуть самі.

# v1.7.1

- macOS: автооновлення стало надійнішим. Якщо ви скасували системний запит на оновлення, комп'ютер повільно запускав нову версію або оновлення зірвалося посередині, Soty більше не застрягає: він повертається до роботи сам і пробує ще раз. Soty також перевіряє, що нова версія підписана нами, перш ніж її поставити.
- Тестувальникам next: якщо 1.7.0 не оновився сам (ви скасували системний запит, оновлення зірвалося або у вас Intel-Mac, де новий Soty довго запускається), поставте 1.7.1 один раз інсталятором із сайту. Далі оновлення підуть самі.

# v1.7.0

- macOS: Soty знову оновлюється сам. Нову версію він завантажує у фоні й ставить, коли закінчаться задачі, без пароля й без інсталятора. Цю версію ще раз поставте з сайту, далі оновлення прийдуть самі.
- Простір має новий вигляд: провідник з одним рядком інструментів, деревом тек збоку, сортуванням за заголовками й одним пошуком; спокійна шапка з одним індикатором, поки нічого не потребує уваги; акаунти й учасники — таблицями. Кнопки, меню й діалоги однакові на всьому сайті, а на телефоні все вміщується.
- Перезашивка працює одразу: якщо своїх картинок у просторі немає, Soty ставить власні — біле тло, кнопка відтворення на початку, стрілка вниз у кінці. Відмовляє лише тоді, коли вимкнено і початок, і кінець. Налаштування перезашивки простору показані стрічкою готового ролика, а відео, які ви вже перезашивали, рахуються як готові самі.
- Каталог більше не зависає мовчки: раунд або завершується з причиною, або чекає з межею часу. Зупинена публікація каже, чому, і її можна надіслати знову; створення одразу відмовляє в тому, що не вийде. Багато каталогів одночасно оновлюються без черг одне за одним і вміщуються в ліміти Google.
- Менеджер каталогів: каталог у роботі блокує свої налаштування, «Стоп» зупиняє будь-яку роботу, а смуга рухається лише тоді, коли робота справді йде.
- Файли виходять із Soty без метаданих — без камери, телефона, GPS, дати зйомки й підпису кодувальника. Виділені файли скачуються одним махом.
- Запуски: кілька креативів можна назвати однією своєю назвою; запуск із провідника називається за креативом; кинутий на будь-якому кроці запуск зберігає чернетку; «Прибрати всі» креативи одним натиском, з можливістю повернути. Двадцять картинок-креативів публікуються за хвилини, а не за двадцять хвилин.
- Акаунти: агент або зайнятий, або вільний, без «невідомо»; ручні записи тепер — нотатки з кольоровою позначкою.
- Кнопка живлення показує, наскільки зайнятий комп'ютер: процесор чи відеокарта, з числом.
- Простір можна покинути з меню «…» у списку просторів; власник, який лишився в просторі сам, може його видалити, утримуючи кнопку 5 секунд.
- Фонова робота більше не зупиняється мовчки, а відмови Google Диска чи диска комп'ютера мають зрозумілу причину.
- Прибрано ціль донатів і вікно донату.

# v1.6.3

- Фонова робота відновлюється сама, якщо Soty після різкого вимкнення комп'ютера більше не може прочитати свій збережений доступ: сайт налаштовує її заново без перезапусків і ручних дій.
- Заповнений Google Диск тепер так і називається («На Google Диску закінчилось місце…»), а не «У вас немає дозволу». Фонова робота через це більше не зупиняється: щойно місце звільниться, вона продовжить сама.
- Оновлення каталогу більше не зависає на «Чекає на комп'ютерний агент», якщо в людини кілька налаштованих комп'ютерів чи залишок попереднього налаштування: роботу бере комп'ютер, який працював останнім.
- Видалене чи перенесене в кошик відео каталогу тепер показується як змінений файл, а не як відсутній дозвіл.
- На застряглому раунді замість «Перезапустіть Soty» з'явилась кнопка «Налаштувати заново».
- «Каталог товарів» на відео, чий каталог видалено, більше не відкриває знову прогрес того видаленого каталогу: можна одразу створити новий.
- Відео, у якому звук довший чи коротший за картинку або починається пізніше, тепер перезшивається: раніше такий креатив щоразу падав на перевірці («Результат відео ще не підтверджено»).
- Створення каталогу більше не зупиняється назавжди на «Готово відео 1 з 5», якщо одне відео загубилось ще до початку обробки: Soty сам повертає його в чергу.
- Видалений каталог зупиняє незавершене створення своїх відео.

# v1.6.2

- Вікно помічника менше й більше не ховається під панелями сторінки. Відкрите вікно пам'ятається лише в поточній вкладці: новий захід на сайт починається з маленької кнопки.
- Довге повідомлення в полі помічника прокручується і не ховає перший та останній рядки.

# v1.6.1

- Таблиці помічника: довга назва файлу більше не виштовхує решту колонок за край вікна. У рангах креативів видно ранг, кількість запусків і дату останнього запуску.
- Картка зміни оферів прямо каже, що буде з кожним офером: «→ в архів» або «← з архіву».
- Офер із назвою лише із загальних слів («Новий офер») помічник створює тільки після кнопки, як і будь-яку назву, яку ви не написали самі.

# v1.6.0

- Помічник простору: вікно в кутку, куди можна писати звичайними словами. Він створює й видаляє запуски, записує поповнення й витрати, відповідає на питання на кшталт «скільки витрат за вчора», робить виписку за тегами, знаходить і перейменовує креативи, створює папки й переносить у них файли, вішає теги, запрошує людей, заводить завдання, оновлює й видаляє каталоги, показує ID рекламних кабінетів і ранги креативів. Усе, що змінює дані, спершу показує картку, і виконується лише після кнопки. Діалоги зберігаються 7 днів.
- Чарунки — кредити ШІ: щоденний запас і бонуси, баланс у шапці. Помічник і переклад кажуть ціну до того, як щось списати; якщо щось не вийшло, чарунки повертаються.
- Переклад транскриптів: текст відео з простору перекладається на потрібну мову повними реченнями, з легкою правкою. Переклади лежать під своєю міткою, застарілий переклад так і підписаний, і його можна видалити.
- Каталожний запуск із кількома креативами: SUB «Креатив» у посиланнях товарів тепер має вигляд «перший+N», а товари кожного блоку ведуть на свій креатив. У вибір креативів не можна поставити картинку поруч із відео.
- Форма запуску показує помилки на самих полях, а «Згенерувати» веде до першої з них. Попередній перегляд бюджетів показує всі бюджети, які влазять.
- Фонова робота більше не зупиняється назавжди, коли губиться відповідь сервера: Soty сам налаштовує її заново. Якщо Soty таки втратив дозвіл, на сторінці з'являється кнопка «Налаштувати заново», і перезапускати застосунок не треба.
- Скачування з браузера більше не обрізаються на 32 МБ: великі файли йдуть через Soty.
- Оновлення каталогу, що кілька разів підряд падає з тією самою помилкою, тепер завершується, а не крутиться вічно. Видалені каталоги більше не гальмують перенесення відео в R2.

# v1.5.9

- Каталожний запуск приймає кілька креативів: кілька відео або кілька зображень (змішувати не можна). Кидайте кілька файлів одразу або обирайте з простору.
- Товари каталогу діляться між креативами: у блоці «Розподіл між креативами» біля кожного — повзунок і поле з кількістю копій, кнопка «Порівну» повертає рівний поділ. Товарів не може бути менше, ніж креативів: кількість піднімається сама.
- Кожен товар веде лише на свій креатив, товари одного креативу йдуть у каталозі разом, а ID товару починається з назви креативу.
- Варіації перезашивки роздаються відео по черзі: 30 варіацій на 4 відео — 8 · 8 · 7 · 7. Якщо одне відео не перезашилось, запуск каже, яке саме, і «Повторити» перезапускає лише його.
- Зображення як креативи: у каталозі замість білих картинок стоять ваші, тексти — такі самі, як для білих. З розкладом спочатку стоять білі картинки, у запланований час — ваші. Перемикач «Зображення з R2» обирає, звідки посилання: R2 чи Drive.
- Менеджер каталогів для каталогу з кількома відео лишає перезашивку, R2 і оновлення текстів; для каталогу із зображень — R2 і оновлення текстів. Масові зміни пропускають такі каталоги для недоступних дій і кажуть, скільки пропущено.
- Картка запуску показує всі креативи: «назва +3».
- Налаштування запуску більше не блимають при кожному виборі; рядки креативів компактні: коротка назва, повзунок, кількість, хрестик; «Каталог / Без каталогу» і кількість товарів — одразу під РК, «Каталог» за замовчуванням.
- Сайт менше працює у фоні: вкладка, відкрита без запущеного Soty, більше не надсилає на сервер ту саму перевірку зв'язку кожні 15 секунд, а повернення до вкладки оновлює профіль один раз, а не двічі.

# v1.5.8

- Зашиті відео більше не йдуть на Facebook як слайд-шоу. Facebook рахує середню частоту кадрів усього файлу разом із фінальною картинкою, і довгі відео та відео на 60 кадрів/с поверталися з кількома кадрами на секунду. Тепер фінальна картинка йде з частотою кадрів самого відео — у «Зашивці», у «Компресорі» і в просторі.
- Відео, зашиті раніше, лишаються старими: щоб вони перестали лагати на Facebook, перезашийте їх у цій версії.
- Файл із фінальною картинкою на 40 хвилин став важчим приблизно на 3–7 МБ (удвічі більше для відео на 60 кадрів/с). Швидкість зашивки не змінилася.
- Компресор точніше показує очікуваний розмір відео з довгим фінальним зображенням.
- Ліги креативів: у провіднику простору кожне відео й зображення має емблему ліги — від Воску до Алмаза — за кількістю запусків, і позначку свіжості за давністю останнього. Власник простору може понизити лігу й повернути її назад.
- Плавні переходи: розділи, теки, фільтри, картки й діалоги змінюються без моргання та стрибків; запуск відкривається одразу цілим.

# v1.5.7

- Ця версія виходить для всіх: усе з 1.5.4–1.5.6 нижче.
- macOS: автооновлення застосунку в цій версії вимкнене — нову версію, як і раніше, ставить інсталятор із сайту.

# v1.5.6

- Запуск з каталогом, що зупинився на кроці каталогу, тепер відновлюється кнопкою «Повторити»: готовий каталог знаходиться, а не створюється вдруге.
- Запуск більше не зупиняється, коли Google Drive оновлює версію таблиці каталогу під час перевірки.
- «Згенерувати» спрацьовує з першого натискання, навіть якщо налаштування чи файли змінились у фоні.
- Над посиланням запуску видно піксель, якщо він є в посиланні.
- Налаштування офера й простору зберігаються разом із налаштуваннями відео каталогу, а обраний варіант у перемикачах добре видно.
- Автооновлення застосунку на Mac надійніше: фонова робота не блокує оновлення, скасоване оновлення можна відкрити знову, а причина відмови зрозуміла.
- Подвійний клік по папці відкриває її з першого разу, а панель деталей папки показує іконку.
- Транскрипти пакетної обробки доходять до каталогу, і переміщена версія файлу на Drive більше не обриває пакет.
- Інсталятор Windows лишає ярлики в меню «Пуск» і на робочому столі.

# v1.5.5

- Загальний пул білих картинок працює в пілотних просторах: каталоги беруть картинки з пулу, а вкладка «Каталог» показує, звідки вони.
- Поповнення пулу в адмінці не зупиняється, коли сервер не встигає обробляти картинки: завантаження чекає й продовжується само.
- Перемикання між пілотним і звичайним простором більше не плутає, чиї картинки показувати.
- Нові каталоги знову заповнюють усі стовпчики: розмір, матеріал, візерунок, стиль, стать, доставку, вагу й застереження до пропозиції.
- Кнопка «Менеджер каталогів» у шапці простору такого ж розміру, як сусідні.

# v1.5.4

- Загальний пул білих картинок: у пілотних просторах каталоги беруть картинки зі спільного пулу Soty. Власник переглядає й поповнює пул в адмінці, у вкладці «Пул картинок».
- Повернулась вкладка «Каталог» у налаштуваннях простору: картинки простору і типові налаштування оновлення каталогів. Туди також веде меню менеджера каталогів.
- macOS: застосунок сам пропонує оновитися до нової версії.

# v1.5.3

- Масовий запуск не губить відео, коли сервер довго перевіряє файл у Google Drive: агент чекає відповіді довше і підхоплює вже створену обробку.

# v1.5.2

- Завдання можна обирати масово так само, як запуски: рамкою мишею, ⌘/Ctrl-кліком, Shift-діапазоном, ⌘A або кнопкою «Вибрати завантажені завдання»; Delete видаляє вибране після підтвердження.
- Додавання перетягнутого відео більше не зависає, поки macOS питає дозвіл на доступ до папки.
- У діалозі «Відкладене відеопосилання» з’явилася кнопка закриття.
- Пошук знаходить і тоді, коли забули перемкнути розкладку («ьн» → «my»): у виборі креативу й файлів, у ⌘K і в запусках.
- Посилання запуску видно повністю — довге посилання переноситься на кілька рядків.
- Перегляд відео сам повторює спробу після короткої відмови сервера, а після невдачі пропонує «Повторити».
- Підтвердження з чіткою головною кнопкою: «Застосувати налаштування «офер»?» — «Застосувати» / «Залишити як є».
- Галочка й стрілка у виборі креативу стоять по центру кружечка.
- Назва каталогу запуску з’являється одразу після старту генерації, а не після перезашивки всіх відео.
- Під кнопками «Для офера» і «Як загальні» видно, що поточні налаштування вже збережені.
- Скопійована примітка лишається позначеною зеленим, як і інші поля результату.
- Редактор запуску відкривається швидше.
- Якщо macOS не дав доступу до «Викачане», результат перетягнутого відео зберігається у «Фільми/Soty», а не губиться.
- Масовий запуск більше не зависає, коли Google Drive змінює версію відео без зміни самого файла (наприклад, після відкриття доступу за посиланням).
- Фонові повтори після збою йдуть з паузами, що наростають (1, 2, 4, 8, 15 хв), а не блокують роботу на годину.

# v1.5.1

- Масові запуски: заготовки налаштувань, генерація всіх одразу, прогрес видно будь-коли, навіть після закриття вкладки.
- Компактні налаштування запуску, одне поле для креативу, копіювання результатів ще до завершення створення.
- Каталог можна перейменувати в результатах і в менеджері; пошук знаходить і за старою назвою.
- Назви, описи й ціни каталогу генеруються автоматично — налаштовувати нічого не треба.
- Календар і вибір часу публікації барабаном.
- macOS: застосунок підписаний і нотаризований Apple — встановлюється без попередження про пошкоджений файл і без команд у Terminal.
- Сумісність відео HEVC, надійніше копіювання відео в R2 та стійкіша робота з Google Drive.

# v1.4.4

- Надійніші каталоги: створення, оновлення, скасування та відновлення після коротких збоїв зв’язку.
- Відкладена публікація зберігає підготовлене відеопосилання; завершений результат більше не тримає скасування в очікуванні.
- Windows: виправлено підготовку перезашивки та комплектність бібліотек транскрибації.
- Запуски самостійно повторюють короткі збої Google Drive; діагностика містить найновіші записи застосунку.

# v1.4.3

- Перезашивка кількох варіацій значно швидша: основа відео готується один раз, а кожна наступна варіація лише дошивається.
- Створення каталогу й перезашивка переживають короткі збої зв'язку та перезапуск Soty на комп'ютері; завислі створення відновлюються самі, без повторних кліків.
- Відкладене відеопосилання з'являється в таблиці за кілька секунд після призначеного часу — навіть коли комп'ютер вимкнений.
- Незавершене створення каталогу видно у вікні «Каталоги» з кнопками «Показати прогрес» і «Скасувати».
- Менеджер каталогів: «Зупинити» спрацьовує завжди, у рядку видно стадію оновлення, фонова робота на комп'ютері відновлюється сама.
- Перенесення файлів до кошика: одна панель із назвами файлів, яка не з'являється знову після закриття.
- Запуски: налаштування офера зберігаються саме для вибраного офера, а вікно не зависає після помилки.
- Нові простори одразу отримують завантаження картинок каталогу в Soty.

# v1.4.2

- Каталог із перезашивкою знову створюється: відео готується, каталог збирається до кінця, і вікно показує результат саме, без повторних кліків.
- Каталог без перезашивки знову створюється без помилки «немає дозволу».
- Відкладене додавання відеопосилання працює: посилання з'являється в таблиці в призначений час.
- Каталоги, що зависли з «Результат ще не підтверджено», перевіряються автоматично й розблоковуються.
- Менеджер каталогів пояснює, коли оновлення чекає на увімкнену фонову роботу комп'ютера.

# v1.4.1

- Кілька відео на один каталог і відкладені посилання тепер доступні всім: у запусках, менеджері каталогів і при створенні каталогу. У 1.4.0 ці можливості були приховані в бета-збірці.
- Застосунок на Mac і Windows сам продовжує створення відеоваріантів і перезашивку через хмару, навіть якщо вкладка Soty закрита.

# v1.4.0

- Soty тепер працює на Mac з процесором Intel: на сайті можна обрати потрібну версію інсталятора.
- Надійніші каталоги: виправлено відновлення після збоїв, скасування та повторні спроби в менеджері каталогів і масових діях.
- Перезашивка й запуски: зрозуміліші причини помилок, скасування без зависань, чітке «Запуск не почався», коли щось треба виправити.
- Позначення РК прямо під час запуску без стрибків інтерфейсу.
- Зрозуміліший імпорт картинок у каталоги, створені зі старими налаштуваннями.

# v1.3.3

- Покращено відновлення оновлень каталогів і безпечні повторні спроби.
- Додано закриття панелей видалення й очищення кошика.
- Розширено діагностику проблем оновлення каталогів.

# v1.3.2

Виправлено помилки та покращено продуктивність.

# v1.3.1

Виправлено помилки та покращено продуктивність.

# v1.3.0

Зустрічайте простір!

# v1.2.10

- Покращено роботу застосунку та зручність використання.
- Виправлено помилки й підвищено стабільність.

# v1.2.9

- Виправлено зависання оновлення каталогів із перезашивкою відео після втрати передачі операції або з’єднання.
- Додано безпечне відновлення покинутих операцій без повторного запуску невизначених завантажень.
- Виправлено зелену заливку прогресу в менеджері каталогів.

# v1.2.8

- Покращено створення запусків, вибір акаунтів, бюджети та роботу з каталогами.
- Додано назву каталогу в SUB, примітки та збереження позначок скопійованих результатів.
- Профілі запусків зберігають дату, URL і примітки та застосовуються після підтвердження.
- Додано дублювання завдань і виправлено відображення акаунтів та фінансової історії.

# v1.2.7

- Виправлено помилки.
- Покращено роботу застосунку.

# v1.2.6

- Покращено швидкість і зручність роботи в просторі.
- Виправлено помилки та підвищено стабільність.

# v1.2.5

- Виправлені деякі баги, покращена продуктивність.

# v1.2.4

- Покращено транскрибацію.
- Виправлено баги.

# v1.2.3

- Виправлено відомі помилки та покращено загальну продуктивність і стабільність Soty.

# v1.2.2

- Виправлено критичні помилки в перезашивці відео.

# v1.2.1

- Refresh the Soty web interface with the new branded workspace experience.
- Remove the legacy unbranded application icon.

# v1.2.0

- Improve overall stability and reliability.
- Fix known issues reported in previous versions.

# v1.1.1

**Team workspace**

- Progress you drag is saved however you let go of it, and leaving a section and coming back no longer undoes what you did.
- A Google Drive authorization returns to the space it started from instead of the workspace root.
- The preview chip counts only work something is actually doing; a pass that stopped stops claiming progress.
- Search filters offer file types and say their values in words; media can be found by name while you attach it to a task.
- Tag a task and log the run in one press. The money column folds from its own caption. An empty state opens the panel that fills it.
- Space settings has the shape the compressor already had.
- A transcription records the language it heard.

**Downloads and pairing**

- The download page offers the installer your machine can actually run, rather than the one the browser claims.
- An unsupported build is stopped at the gate instead of appearing and then failing behind a banner.
- The desktop app pairs again; a rejected token gets one second chance instead of an error screen, and a blocked account check now offers a route back to pairing.
- A compressed upload lands somewhere its owner can find it.
- Shared-link screens are dressed like the rest of the product.

**Speed**

- The workspace loads when someone opens it, not before.
- One abandoned sync job no longer starves every other space.

**Under the hood**

This release is the first cut by the release runner end to end: every environment variable production needs is now declared and checked against the live project before anything ships, the deployment is verified from outside after it lands, a heartbeat re-runs that check every ten minutes, and there is a way back to the previous bundle. Two database fixes close permissions that PostgreSQL had left open by default.

# v1.1.0

- Rebuild Team workspace around Google Drive file access: a folder tree, list and grid views, previews of every kind of file, share-by-link, copy/cut/paste across folders, modified dates, a sort menu, and a space settings dialog split into General, People, Tags, Re-stitch and History tabs.
- Add the Video Stitcher: swap the photo screens at the start and end of a video in seconds without recompressing the video itself, and keep the sound and the second stitch correct.
- Process a whole folder in Team workspace, subfolders included, or only the files you picked: transcribe every video inside and refresh every landing preview, with each transcript saved beside its own video and one panel for every long job.
- Pause a running batch in Team workspace. Nothing new starts, and the file already being processed is suspended too rather than left running.
- Set one re-stitching answer for a whole Team workspace space, and download any video re-stitched with it from the explorer or from a task. Preparing the space's material once makes those downloads take seconds, each of the three waits reports its own progress, and a refusal names its reason.
- Add the Accounts tab to Team workspace: social accounts with their agents, runs that can be marked green, amber or red, money left and top-ups per agent, agent tags, and one-press lists of the day's top-ups grouped by account or by tag.
- Give team tasks their own date, tags from a per-space dictionary, an assignee filter, ordering by tag, per-account progress defaults, and attachments dropped straight onto the task, folders included.
- Tag any file or folder in Team workspace with one of Finder's colours, hide housekeeping files everywhere by one rule, and ask what to do when an upload's name is already taken instead of guessing.
- Link a transcript to its video so it follows renames and moves, asks before its video is deleted, and can be viewed or copied from the card; choose the spoken language on the row and pick a fast or accurate mode.
- Send a Team workspace compression to a local folder or over the original file, and make poster frames for videos Google Drive never made a thumbnail for.
- Redesign the compressor: the drop zone first, an icon-first settings panel with a live summary and a CRF slider that explains itself, file cards with the same four actions, a real pause, honest results and calmer failures.
- Rework the landing optimizer to look and work like the compressor, with a queue, per-landing settings, a destination choice, a before/after comparison and a result list that answers what it was opened for.
- Add the two-factor notebook: keep 2FA keys in a wallet, get a code one press away, and see the countdown stay right after the tab was hidden.
- Keep an opened landing unpacked so the second look is instant, and stop the preview from offering the browser's own download and cast controls.
- Order the tool catalogue by reading order and ship the stitcher without a development acknowledgement.

# v1.0.4

- Make stopping or cancelling local work reliably terminate its child processes and release the shared CPU budget, including on Windows.
- Recover cleanly from interrupted, restarted, or empty queues, and never return a compressed file that is larger than its source.
- Reduce startup downloads and unnecessary interface updates while keeping live progress and brief Agent disconnects accurate.
- Protect local file access with scoped tickets, remove session tokens from resource URLs, and redact private file paths from relayed errors.
- Refresh Team Workspace navigation, background operations, invitations, file actions, accessibility, and Ukrainian localization.

# v1.0.3

- Fix the Windows production bundle so Supabase configuration is included instead of showing a development configuration error.
- Let an already-open hosted Soty page discover and securely pair with the Windows Agent without opening a second interface from the tray.

# v1.0.2

- Bundle the .NET Desktop Runtime into the Windows app so Soty starts immediately after installation without sending users to a separate Microsoft download.
- Add a release contract test that prevents future Windows builds from accidentally restoring the external .NET prerequisite.

# v1.0.1

- Release the first test version of Soty for Windows alongside a fully rebuilt macOS app.
- Fix several reliability issues, including Windows Agent recovery after a native crash and compression queue recovery after cancellation.

# v0.9.21

- Open a dropped landing folder directly in Landing Gallery, with the local Agent resolving it safely before previewing it.
- Keep the Soty app, Finder extension, and Windows components consistently named in packaged builds.

# v0.9.20

- Rename the native Soty app and Finder extension executables consistently, so diagnostics and bundled components use the current product identity.
- Keep Landing Gallery toolbar controls clear and reachable across narrower desktop and mobile layouts.
- Isolate Team Workspace transfer staging under the Soty name.

# v0.9.19

- Finish active local work before handing an update to the new Soty Agent, while refusing new work on the retiring Agent so the handoff completes automatically.
- Replace technical startup errors from legacy background Agents with a clear menu-bar update state and an optional safe restart.
- Prevent an older Soty app from displacing a newer local Agent during an update handoff.

# v0.9.18

- Let an installed Soty update recover from a verified orphaned older Agent after you explicitly confirm the restart, instead of leaving port 43120 permanently occupied.
- Make new packaged Agents track their native launcher explicitly, so an early launcher exit cannot strand a future Agent in the background.

# v0.9.17

- Make Landing Preview scans cancel immediately and time out safely when a selected folder is unavailable, so the interface never remains stuck scanning.
- Show live Google Drive catalog-sync progress across Team Workspace and keep optimized dropped ZIP landing archives beside their originals.

# v0.9.16

- Show live Google Drive catalog-sync progress across Team Workspace, including found items, queued folders, recent activity, and clear guidance if a scan stalls.
- Keep optimized dropped ZIP landing archives alongside their original files, and preserve clear landing-gallery controls on narrower screens.

# v0.9.15

- Let Team Workspace owners safely queue a complete Google Drive rescan of the already connected folder, without replacing or detaching it.
- Preserve catalog identity while reconnecting the same Drive root, give clearer recovery guidance for an empty landings gallery, and keep team task changes live for other members.
- Refine Creative Library media actions, selection, links, previews, and task creation so everyday team work stays clear and accessible.

# v0.9.14

- Keep long task descriptions readable inside Team Workspace cards instead of letting unbroken text overflow the layout.
- Restore localized update notes in the signed stable release manifest so the updater can validate and show the release correctly.
- Document the complete production deployment and catalog-sync setup for Team Workspace and Creative Library Edge Functions.

# v0.9.12

- Rebuild video transcription on Whisper’s native voice-activity long-form pass for noticeably more accurate results, especially on ads with long trailing silence.
- Stop the transcript from ending in a spurious “subtitle credit” line (for example an Arabic translator credit) that the old engine could hallucinate.

# v0.9.11

- Refresh Soty’s web and social-brand assets, including theme-safe header lockups.
- Replace the macOS menu-bar film icon with a partially filled honeycomb mark and simplify its version label.
- Deploy the hosted web app to the current `soty-app` Cloudflare Pages project.

# v0.9.10

- Add a shared Team Workspace landings gallery with search, filters, safe full previews, and consistent device, colour-scheme, and zoom controls.
- Render source-bound previews once through the local Soty app, share cached WebP previews with the whole team, invalidate them when a source changes, and open team spaces in the standalone landing previewer.

# v0.9.9

- Add a dedicated technical support message form to the account menu, separate from donation options.
- Restrict the Team Workspace pilot to administrator-designated spaces and prevent legacy workspaces from bypassing its access gate.

# v0.9.8

- Add a launch waitlist for the team workspace, with an admin view of interested users and production database enforcement for pilot team creation.
- Improve team workspace layouts on narrower screens and route support requests to the new Soty support address.

# v0.9.6

- Increase the application-wide interface scale and align the public sign-in header and dialog geometry with the authenticated tools experience.
- Replace the dark-theme Google sign-in tile with a clean brand mark and refresh Soty's public, application, and installer artwork.
- Improve local media processing reliability, support-directory migration, entitlement handling, and packaged Finder actions.
- Advance team workspace readiness, invitation messaging, analytics coverage, and production contract generation.

# v0.9.5

- Complete the Soty rebrand across local Agent messages, Finder image conversion, landing exports, runtime notices, application icons, and installer artwork.
- Refresh the web app’s installable icon and manifest metadata so browsers pick up the Soty identity reliably.

# v0.9.4

- Simplify Soty’s public homepage and align Google OAuth branding and privacy surfaces with the released product.
- Keep the not-yet-ready Google Drive workspace out of the production OAuth scope configuration.

# v0.9.3

- Full rebrand to **Soty** across the local macOS app, Windows installer, web application, downloadable artifacts, and app icons.
- Replace the header mark with a clean Soty SVG lockup and make its light/dark appearance cross-fade smoothly without residual transition artifacts.
- Add the Soty honeycomb visual system and align the interface, progress styling, metadata, and install experience with it.

# v0.9.2

- Move the canonical Soty web app to `https://soty.pp.ua` and align the packaged Agent, authentication callbacks, Google Drive workspace flow, and production release checks with the new origin.

# v0.9.1

- Stop the local agent from loading the CPU in the background when nothing is running: cancelling, removing, or restarting a task now actually stops the media work it started, instead of letting hidden ffmpeg passes keep the machine warm until the agent is quit.
- Fix cancelling a task while it is preparing images so it stops immediately and is reported as cancelled rather than failed.
- Fix the queue occasionally refusing to start a new task "as if it were already busy" until the agent was restarted, including after a failed start or a brief media-engine hiccup.

# v0.9.0

- Add Team Workspace for creating teams, inviting up to 50 members, managing roles and independent file/metadata permissions, and transferring ownership safely.
- Connect one shared Google Drive root per team through a fail-closed OAuth flow, with server-held credentials, live ancestry/capability checks, resumable transfers, and recoverable file operations.
- Add a permission-filtered media catalog with canonical classification, GEO/language/offer/tag metadata, combined search and filters, bounded transcript indexing, and durable synchronization.
- Preview video, images, transcripts, archives, and isolated landing packages, then run existing Soty tools and return separate provenance-linked results without overwriting sources.
- Add RLS-protected database authority, scoped transfer grants, append-only audit, privacy-safe analytics, bilingual UI, and old-Agent compatibility gates for the new team routes.

# v0.8.10

- Load external fonts, images, and scripts when rendering landing previews so they match the published page instead of blocking every outside request.
- Add desktop, tablet, and mobile device presets plus a light/dark theme for previews, and a grid overview to scan every landing at a glance.
- Render several landings at once instead of one at a time, with a per-render time limit and de-duplicated extraction for ZIPs that hold multiple landings.
- Remember opened catalogues, remove a folder from the list, flag folders whose source went missing, and stop re-scanning the whole folder on every visit.
- Zoom previews with Ctrl/⌘ + scroll and drag to pan, keep the collapsed sidebar keyboard-safe, and reconnect automatically after the local agent restarts.

# v0.8.9

- Preserve custom zoom, fit mode, and sidebar state while switching landings and after reopening Landing Preview.
- Replace browser-default grey toolbar buttons with theme-aware Soty controls and restore readable warning contrast in dark mode.
- Capture long pages as seamless full-resolution WebP slices instead of silently saving only the 1440 × 900 viewport, including pages that scroll inside a nested container.
- Reject empty or invalid cached screenshots, eagerly settle lazy-loaded content, automatically rebuild previews created by the old capture profile, and retain the previous valid preview if rebuilding fails.

# v0.8.8

- Add a dedicated full-screen Landing Preview tool that recursively finds `index.html`/`index.htm` landing roots, builds a source tree, and supports search, previous/next navigation, keyboard controls, zoom presets, and true full-screen viewing.
- Render private full-page WebP previews in the bundled Chromium Headless Shell, block external traffic, preserve the last successful image when a refresh fails, and reuse unchanged previews through a persistent local cache.
- Support Google Drive for desktop folders through their mounted Finder/Explorer path, including normal on-demand hydration without Google credentials or a Drive API integration.
- Discover one or many landings inside ZIP archives, safely inspect and extract them into managed cache storage, and reject traversal paths, links, archive bombs, encrypted archives, and unsafe desktop filenames.
- Add current/changed/full rebuild controls, cache clearing, cancellation, recent catalogues, source reveal/open actions, localized EN/UA UI, packaging verification, and end-to-end scanner, cache, HTTP, UI, and real-renderer tests.

# v0.8.7

- Split long, punctuation-poor transcripts into short natural segments before translation, preventing oversized model requests and making results easier to read.
- Detect repetitive or truncated translator output and retry it in smaller pieces with anti-repetition decoding instead of preserving generated copy-paste.
- Improve Hindi and Urdu translation by deriving a timestamp-mapped English meaning pass directly from the speech while keeping the original-language transcript visible.
- Preserve slang, profanity, explicit terms, and source detail in the translation prompt instead of softening or summarizing them.

# v0.8.6

- Clean transcripts of decoder artifacts: stray "..." markers, `[BLANK_AUDIO]`/`(music)` annotations, and duplicated phrases at window seams no longer appear in results.
- Improve recognition of quiet or unevenly mixed speech by normalizing audio loudness before decoding, and recover from decoder repetition loops instead of keeping them.
- Opening a transcript's detail view now joins the translation already in progress instead of restarting it, and interrupted translations resume from where they stopped.
- Show translated text progressively as segments finish, with a character-weighted progress bar and a continuous elapsed/ETA shared between the list and the viewer.
- Add a cancel control for a running translation, a retry control on the list row, and keep the translator warm for 30 minutes so pauses between files no longer pay a full model reload.
- Add "Save with translation": packages the creative into a folder named after the source language and character count, next to the original file, together with a transcript-and-translation text file.

# v0.8.5

- Require a signed-in Soty account to use the local tools; the app confirms the account with the server occasionally and keeps working offline for several days between checks.
- Verify the update manifest's signature before offering any download, so the installer a browser is pointed at cannot be redirected by anyone who does not hold the release key.
- Make navigation flow: the header stays in place across pages, tools and settings transition instead of snapping, and a finished compression morphs from its size estimate into the real result.
- Preserve the transcription queue across restarts, showing interrupted work as retryable instead of silently dropping it.
- Replace the developer password for in-development tools with a clear "still in development, open at your own risk" confirmation.
- Add the groundwork for a future Windows build without changing macOS behavior.

# v0.8.4

- Detect and remove previously embedded static opening and ending sections before estimating a replacement, keeping predicted duration and output size accurate.
- Preserve compressor selections while navigating within Soty and remove stale leave-page prompts and redundant interface copy.
- Refine image embedding controls and responsive layouts across the compressor, account, landing, and transcription interfaces.

# v0.8.3

- Update the local Agent's HTTP routing and static-file dependency chain to patched releases after new production advisories were detected.
- Supersede v0.8.2 without changing its compression, image-pool, re-embedding, repeat, or launch behavior.

# v0.8.2

- Keep Soty idle after launch instead of opening a page automatically; open the interface manually when needed.
- Make **Optimal** explicitly use 30 FPS, CRF 26, and a 720p longest side, with the values visible under the preset button.
- Add scrollable opening and ending image pools, choosing images randomly without repeats until every image in the pool has been used.
- Add **Replace existing** to remove static opening and ending runs before embedding new images and compressing the video.
- Let completed videos run again from their original source with current settings through **Repeat** or **Compress selected**.

# v0.8.1

- Make Finder image conversion reliably use the files selected when the submenu opens, so PNG, JPEG, and WebP actions work even after Finder clears its transient selection.
- Keep the stable and development Finder bridges isolated when both Soty builds are installed, and add privacy-safe native diagnostics for failed handoffs.

# v0.8.0

- Convert one or many selected still images directly from Finder through a native **Convert to** submenu.
- Export PNG, JPEG, or WebP beside each original with collision-safe names; HEIC/HEIF remains available as an input when macOS can decode it, but is not offered as an output.
- Keep conversion private and unobtrusive: Soty queues the work in the local Agent without opening the browser UI and reports completion through macOS.
- Ship the Finder action inside both production and development app bundles, with localized English and Ukrainian labels and a reusable media-action queue for future video workflows.

# v0.7.4

- Automatically translate every completed transcript in the background using the Soty interface language as the default target.
- Show compact per-file translation status and real segment progress directly in the transcription queue.
- Let users change the translation language from a completed file row, cancelling stale work and restarting progress safely.
- Reuse model-versioned translations from the local cache, join repeated in-flight requests, and avoid duplicate inference across identical queued transcripts.

# v0.7.3

- Add a localized **Copy all** action below the transcription queue that copies every completed non-empty transcript in visible order with numbered headings.
- Make **Show in Finder** reveal the original audio or video and stop creating a neighboring plain-text transcript file.
- Use computer-neutral privacy and local-processing copy instead of Mac-specific wording.
- Prevent duplicated words where overlapping transcription windows meet.

# v0.7.2

- Translate transcript segments concurrently and overlap alignment with translation, roughly a 3× speedup on Apple Silicon; keep the model resident so a mid-job pause no longer forces a costly reload.
- Replace the indeterminate translation spinner with a real progress bar that shows the completed percentage and an estimated time remaining.
- Keep karaoke word highlighting from clearing a text selection the user made, and pause the highlight only while a drag is in progress so the selection survives.
- Center the spoken karaoke word reliably in the middle of the viewport as playback advances, measured against the scroll container so it no longer drifts.
- Make the light/dark theme reveal animation portable across browsers by driving the circular wipe from CSS instead of a Chromium-only Web Animations path.

# v0.7.1

- Fix the bilingual transcript viewer's mirrored scroll so the translation column reaches the very top and bottom instead of stopping short, and never overshoots past the last segment.
- Add a live translation progress bar and elapsed-time counter so a running on-device translation shows that it is working and how long it is taking.
- Make the karaoke word highlight clearly readable — a brighter fill and stronger underline, with a dedicated stronger treatment in dark theme.
- Follow the karaoke word smoothly, keeping the spoken word centered in the visible area line-by-line instead of only recentering per segment.
- Report full confidence for a selection whose text is identical on both sides (for example numbers like "25"), instead of the aligner's noisy estimate.

# v0.7.0

- Turn the completed-transcript view into a fully local bilingual split-screen viewer with on-device TranslateGemma translation, race-safe language switching and cache reuse, independent RTL direction, mirrored source↔target selection, measured green→yellow alignment confidence, accessible Copy controls, and reduced-motion support.
- Add one-confirmation, byte-weighted installation of Whisper large-v3, pinned llama.cpp/TranslateGemma, and Multilingual E5. Downloads resume verified `.part` files across CDN disconnects, validate exact size and SHA-256, install atomically, support cancel/retry, and never make a failed translator change a successful transcription into a failure.
- Preserve full Whisper word timestamps in a private structured sidecar while leaving the neighboring plain `.txt` unchanged. Fix karaoke lag/catch-up jumps by keeping timestamp decoding enabled, retaining true chunk offsets during overlap deduplication, and scheduling video highlights from presented-frame media time.
- Add an expandable local media player with custom controls and source-word seeking. Browser-safe originals stream through a token-gated HTTP Range endpoint; unsupported media is converted locally to a cached H.264/AAC MP4 preview without exposing file paths.
- Add a long-lived, authenticated Unix-socket translation worker, a local Multilingual E5 phrase aligner, model/version-aware caches, stale-request cancellation, dedicated document/translation/media APIs, packaging notices, and deterministic plus opt-in real-model smoke coverage.

# v0.6.7

- Recover speech skipped at any unstable transcription-window boundary by retrying the combined context with an independent timestamp-aware decoder path.

# v0.6.6

- Improve local transcription accuracy by using overlapping speech windows and recovering phrases that fall on recognition boundaries.

# v0.6.5

- Remove incomplete duplicate lines when Whisper emits a corrected continuation after a mid-word decoder fragment.

# v0.6.4

- Fix incomplete local transcriptions and repeated phrases by preserving Whisper's timestamp tokens during long-form decoding.

# v0.6.3

- Add a local Transcription tool that turns audio and video into plain text fully on-device via whisper.cpp, with automatic language detection across 99 languages, a multi-file queue, and a large text preview with one-tap copy.
- Keep the installer small by fetching the speech model once on first use (with confirmation and progress) into Application Support, verified by checksum; skip silence with VAD and use beam-search decoding for accuracy.
- Gate the Transcription tool behind the developer pass while it is finalized.

# v0.6.2

- Recover safely when the bundled FFmpeg or FFprobe runtime becomes unavailable, preserving completed output validation and queued work across an automatic Agent restart.
- Require stable builds to run from Applications so ejecting a DMG cannot interrupt the media runtime during compression.
- Add a localized in-app update notice with short release summaries and a direct immutable download.
- Restore analytics ingestion for released 0.6.1 clients and retain partially acknowledged offline batches correctly.

# v0.6.1

- Add a persistent light/dark theme switch across the main app, authentication and legal pages, with system-theme detection.
- Add an animated circular theme reveal with accessible reduced-motion and browser fallback behavior.

# v0.6.0

- Redesign Landing Optimizer around compact, expandable landing cards with end-to-end progress and clearer completion summaries.
- Add multi-landing ZIP and folder imports with a sequential optimization queue and independent per-landing actions.
- Add large image previews, including draggable before/after comparisons and single previews when the original image is kept.
- Recompress WebP images when it reduces file size, while always retaining the original when an optimized result would be larger.
- Open Landing Optimizer to every Soty user without the developer-pass gate.

# v0.5.5

- Redesign image embedding controls with compact square previews, responsive settings, inline validation transitions and accessible image actions.
- Add metadata removal for every compressor output, enabled by default and configurable per queued job.
- Improve compression settings alignment and remove redundant local-processing copy from the editor.

# v0.5.4

- Improve the compressor settings layout and native select styling.
- Mark protected tools as in development without showing a misleading Agent readiness status.

# v0.4.0-test.1

The product is now **Soty**, and the macOS menu bar app is **Soty Agent** (Agent API v5).

- Full rebrand from Local Video Compressor to Soty / Soty Agent, including a new app icon and a new DMG appearance.
- New purple design system and motion system in the web UI.
- New hosted origin: <https://soty-app.pages.dev>.
- Local queue, settings, estimate cache and managed images are migrated automatically from the old `~/Library/Application Support/Local Video Compressor` directory on the first launch of Soty Agent.
- Uploaded (dropped) outputs are now saved to `~/Movies/Soty`.

## Updating the test build

Because the app bundle was renamed, dragging Soty Agent into Applications does **not** replace the old app. Quit **Local Video Compressor Agent** from its menu bar icon, delete it from Applications, then install **Soty Agent** from the new DMG. Your local data is migrated automatically.

This remains an ad-hoc-signed, non-notarized Apple Silicon test build. After copying it to Applications, run:

```bash
xattr -dr com.apple.quarantine "/Applications/Soty Agent.app"
```

# v0.3.0-test.2

This patch release fixes the **Embed images into video** switch in the bundled and hosted interfaces. The web client now sends only writable image settings to the Agent; managed opening/final image metadata remains restricted to the dedicated image API. This prevents the `400 Bad Request` response that previously returned the switch to its off state.

It includes the image-embedding pipeline introduced in `v0.3.0-test.1`:

- Add an optional opening image for exactly one output frame, a silent final image of a custom or per-video random duration, or both.
- Adapt PNG, JPG/JPEG and WebP images independently to every output using fill/crop, fit/pad or stretch.
- Build the complete video and stereo-silence timeline in one FFmpeg filter graph and one H.264/AAC MP4 encode; no large uncompressed intermediate file is created.
- Freeze the selected images, encoding controls, fit mode and random duration separately for every queued job.
- Include the static section in sequential size estimates, progress, elapsed time, output naming and final FFprobe validation.
- Show image previews, concrete queued durations, expected total duration, real processing stages and localized diagnostics in English and Ukrainian.
- Store uploaded image bytes under opaque local asset IDs. Browser requests remain structured, and FFmpeg still runs with argument arrays and `shell: false`.

The Agent API remains version 4. The hosted page is compatible with Agent `v0.3.0-test.1` and later; this download includes the corrected bundled interface as `v0.3.0-test.2`.

## Updating the test build

Replace **Local Video Compressor Agent** in Applications with this version. Builds from `v0.2.0-test.1` and later perform a version-aware handoff after active compression finishes. The legacy `v0.1.0-test` build still requires one manual quit from its menu-bar icon before replacement.

This remains an ad-hoc-signed, non-notarized Apple Silicon test build. After copying it to Applications, run:

```bash
xattr -dr com.apple.quarantine "/Applications/Local Video Compressor Agent.app"
```
