# catalog.creation_failed

Рівень 1 · catalogs · WATCHDOG C10 · міграція 20261231925000, 996960, 996970, 20270113110000, 20270118200000, 20270118500000

## Що означає

За 24 год рядки швидких каталогів закінчились `failed` або генерації — `interrupted`. Причина —
вид і код: `quick_row_failed:<код>`, `generation_interrupted:<код>` (`none` — без коду).
Суб'єкт — простір. Це інформація: окрема відмова може бути чесною (ліміт, формат).
Генерація `interrupted` з `NOT_FOUND`, чиє вихідне відео користувач сам поставив у кошик
(`lifecycle = trashed`), — це його дія, а не вада: її не показано (996960). `NOT_FOUND` при відео на
місці і будь-який інший код — як раніше. Коди, які виправляє сама людина (`SOURCE_CHANGED`,
`NEEDS_REAUTH`, `PERMISSION_DENIED`), не показано (996970).

Google-простори (`storage_backend = drive`) жодна перевірка не обслуговує: рядки з їхнім `team_id` відсікає
`private.vady_apply` (20261231996985), знахідки, відкриті для них, самі закриваються на наступному проході.

`interrupted` без коду — це пауза (створення чекає на перезашите відео й повертається кожні 30 с), тому
падінням вона стає лише коли створенню понад годину (20270102110000).

Сон чи вимкнення комп'ютера — не падіння (20270113110000): не показано рядки з
`AGENT_REQUIRED`, генерації, які сервер сам закрив з `no_computer`, і `interrupted` без коду, поки
комп'ютер офлайн і відео ще готуються. Комп'ютер працював, а сервер здався, —
`catalog.creation_closed_while_agent_working`.

Створення, яке людина скасувала (`canceled_at` спроби швидкого каталогу), не падіння
(20270118200000): скасування закриває лише ті, що ще не відкриті; те, що вже чекало на відео, лишається
`interrupted` без коду і за годину виглядало б обірваним. Ключ зв'язку: `intent.request_key =
'product-catalog:' || row.child_key`.

Перервана з кодом генерація, чий рядок ще повторюють (`pending`/`running`, менше 24 спроб), не падіння
(20270118500000): коли спроби вичерпано, рядок `failed` і його називає `quick_row_failed:<код>`.

## code_locations

- `supabase/migrations/20270113110000_vady_a_sleeping_computer_is_not_a_failed_creation.sql` — `private.vady_check_catalog_creation_failed` (остання версія)
- `supabase/migrations/20270102110000_vady_a_waiting_creation_is_not_a_failure.sql` — попередня версія
- `supabase/migrations/20261231996985_vady_google_spaces_are_not_served.sql` — `private.vady_apply` (фільтр Google-просторів)
- `supabase/migrations/20261231996970_vady_only_what_we_can_fix.sql` — `private.vady_user_failure_codes`
- `supabase/migrations/20261231996960_vady_creation_of_a_trashed_video_is_not_a_failure.sql` — попередня версія
- `supabase/migrations/20261231925000_vady_checks_catalog_background_queues.sql` — перше визначення
- `supabase/functions/drive-ops/quick-catalogs.ts` — швидкі каталоги
- `supabase/migrations/20261201113000_catalog_generation_recovery.sql` — генерації каталогу
- `apps/web/src/team/product-catalog/CreateProductCatalogDialog.tsx` — створення в інтерфейсі

## Відомі причини

- 18.12: `generation_interrupted:invalid_response` — один збій, повтор через 24 с зробив каталог; крок, що
  дав код, не видно (після успіху код стирається).
- 10.12: `STORAGE_QUOTA_EXCEEDED` (ліміт R2), `PROCESS_FAILED` (агент), `VIDEO_R2_UNSUPPORTED_FORMAT`.
- `interrupted` без коду — створення висіло, доки прибирач не закрив (AUDIT клас 2).

## Безпечно

- `npm run analytics -- catalog-generations --json`, `diagnose <fingerprint>`.

## Не робити

- Не повторювати створення за користувача.
