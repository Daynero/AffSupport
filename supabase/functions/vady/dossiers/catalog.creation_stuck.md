# catalog.creation_stuck

Рівень 2 · catalogs · WATCHDOG C10 · міграція 20261231925000

## Що означає

Створення каталогу зависло: рядок швидкого каталогу `pending` без руху 15 хв (`quick_row_pending`)
або генерація каталогу у відкритому стані 30 хв (`generation_<стан>`, напр. `generation_reserved`).
Суб'єкт — простір.

## code_locations

- `supabase/migrations/20261231925000_vady_checks_catalog_background_queues.sql` — `private.vady_check_catalog_creation_stuck`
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
