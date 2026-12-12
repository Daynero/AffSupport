# catalog.creation_stuck

Рівень 2 · catalogs · WATCHDOG C10 · міграція 20261231925000, 996950, 996970

## Що означає

Створення каталогу зависло: рядок швидкого каталогу `pending` без руху 15 хв (`quick_row_pending`)
або генерація каталогу у відкритому стані 30 хв (`generation_<стан>`, напр. `generation_reserved`).
Суб'єкт — простір.

Поки комп'ютер вимкнений чи спить (немає claim/probe за 30 хв), а простір має відео, що ще
готуються, створення не вважається завислим (996970).

Простори Google Drive (`storage_backend = drive`) заморожені (рішення власника 05.12) і сюди не потрапляють (996950): знахідки, відкриті для їхніх суб'єктів, самі закриваються на наступному проході.

Google-простори (`storage_backend = drive`) жодна перевірка не обслуговує: рядки з їхнім `team_id` відсікає
`private.vady_apply` (20261231996985), знахідки, відкриті для них, самі закриваються на наступному проході.

## code_locations

- `supabase/migrations/20261231996985_vady_google_spaces_are_not_served.sql` — `private.vady_apply` (фільтр Google-просторів)
- `supabase/migrations/20261231996970_vady_only_what_we_can_fix.sql` — `private.vady_check_catalog_creation_stuck` (остання версія), `private.vady_agent_online`
- `supabase/migrations/20261231996950_vady_drive_spaces_frozen.sql` — `private.vady_drive_space`
- `supabase/migrations/20261231925000_vady_checks_catalog_background_queues.sql` — перше визначення
- `supabase/migrations/20261226530000_quick_catalog_admission.sql` — рядки швидких каталогів
- `supabase/migrations/20261201113000_catalog_generation_recovery.sql` — генерації каталогу
- `supabase/functions/drive-ops/quick-catalogs.ts` — швидкі каталоги
- `apps/web/src/team/product-catalog/CreateProductCatalogDialog.tsx` — створення в інтерфейсі

## Відомі причини

- 10.12: 1 генерація `reserved` з 26.11 (прибирача для `reserved` немає).
- Створення висить годинами, коли варіант перезашивки падає (AUDIT клас 2).

## Безпечно

- `npm run analytics -- catalog-generations --json`.

## Не робити

- Не переводити генерацію в `interrupted` руками (прибирання старих `reserved` — фаза 4).
