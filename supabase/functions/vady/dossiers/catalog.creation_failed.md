# catalog.creation_failed

Рівень 1 · catalogs · WATCHDOG C10 · міграція 20261231925000

## Що означає

За 24 год рядки швидких каталогів закінчились `failed` або генерації — `interrupted`. Причина —
вид і код: `quick_row_failed:<код>`, `generation_interrupted:<код>` (`none` — без коду).
Суб'єкт — простір. Це інформація: окрема відмова може бути чесною (ліміт, формат).

## code_locations

- `supabase/migrations/20261231925000_vady_checks_catalog_background_queues.sql` — `private.vady_check_catalog_creation_failed`
- `supabase/functions/drive-ops/quick-catalogs.ts` — швидкі каталоги
- `supabase/migrations/20261201113000_catalog_generation_recovery.sql` — генерації каталогу
- `apps/web/src/team/product-catalog/CreateProductCatalogDialog.tsx` — створення в інтерфейсі

## Відомі причини

- 10.12: `STORAGE_QUOTA_EXCEEDED` (ліміт R2), `PROCESS_FAILED` (агент), `VIDEO_R2_UNSUPPORTED_FORMAT`.
- `interrupted` без коду — створення висіло, доки прибирач не закрив (AUDIT клас 2).

## Безпечно

- `npm run analytics -- catalog-generations --json`, `diagnose <fingerprint>`.

## Не робити

- Не повторювати створення за користувача.
