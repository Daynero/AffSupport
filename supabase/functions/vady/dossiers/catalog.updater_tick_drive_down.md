# catalog.updater_tick_drive_down

Рівень 3 · catalogs · від Чо (catalog-flow 2.7б) · міграція 20261231928000

## Що означає

У всіх відповідях тіку `catalog-updater` за 30 хв (≥ 2, перша — щонайменше 25 хв тому)
`value.drive` ≠ `available`: уся робота Drive (каталоги Drive-просторів, їхні публікації,
прибирання) пів години не виконується. Причина — `drive:<код>`. Каталоги R2 при цьому оновлюються.
Коротше (15–30 хв) — це `catalog.updater_tick_degraded`.

Не прив'язаний до простору (суб'єкт — не простір), тому фільтр Google-просторів
(20261231996985) його не стосується.

## code_locations

- `supabase/migrations/20261231928000_vady_check_catalog_updater_tick_degraded.sql` — `private.vady_catalog_updater_tick_state`, `private.vady_check_catalog_updater_tick_drive_down`
- `supabase/functions/catalog-updater/index.ts` — `readDriveAccess`, «[catalog-updater] Drive work skipped» (після гілки Чо)
- `scripts/analytics/database-health.ts` — бачить лише HTTP-статус

## Відомі причини

- Немає змінних середовища OAuth Drive у edge-функції або вимкнено шлюз OAuth.

## Безпечно

- Перевірити секрети/змінні edge-функції (лише наявність, не значення).

## Не робити

- Не друкувати й не копіювати значення секретів.
