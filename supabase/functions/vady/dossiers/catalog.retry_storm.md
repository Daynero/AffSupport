# catalog.retry_storm

Рівень 2 · catalogs · WATCHDOG C06 · міграція 20261231925000

## Що означає

Фонова робота повторилась ≥ 5 разів без успіху і рухалась за останні 7 днів. Причина — вид:
`sync_job`, `r2_copy`, `r2_purge`, `image_purge`, `rename`, `quick_row`, `sheet_edit`,
`restitch_slot`, `workspace_recovery`. Суб'єкт — каталог, якщо робота його називає, інакше простір.
`attempts_band` — 5+ / 10+ / 30+, `codes` — коди помилок.

Google-простори (`storage_backend = drive`) жодна перевірка не обслуговує: рядки з їхнім `team_id` відсікає
`private.vady_apply` (20261231996985), знахідки, відкриті для них, самі закриваються на наступному проході.

## code_locations

- `supabase/migrations/20261231996985_vady_google_spaces_are_not_served.sql` — `private.vady_apply` (фільтр Google-просторів)
- `supabase/migrations/20261231925000_vady_checks_catalog_background_queues.sql` — `private.vady_check_catalog_retry_storm`
- `supabase/functions/catalog-sync/worker.ts` — синк сховища
- `supabase/functions/catalog-video-r2/worker.ts` — R2-копії і пурж
- `supabase/functions/drive-ops/quick-catalogs.ts` — швидкі каталоги
- `apps/web/src/team/product-catalog/CatalogRenameDialog.tsx` — перейменування

## Відомі причини

- На 10.12 — 0. Старі вересневі sync-задачі з 1000 спроб відсіяні вікном 7 днів.

## Безпечно

- Читати відповідну analytics-проєкцію за id з evidence.

## Не робити

- Не скидати лічильники спроб: вони — єдиний слід шторму.
