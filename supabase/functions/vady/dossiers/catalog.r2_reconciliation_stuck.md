# catalog.r2_reconciliation_stuck

Рівень 3 · catalogs · міграції 20261231922000, 20261231926000 (WATCHDOG C16)

## Що означає

Каталог на карантині звірки (`reconciliation_required`): раунд записав результат, але не
підтвердив його, і item стоїть, доки звірка не розв'яже. Причина: `r2_reconciliation` (простір R2,
понад 20 хв) або `drive_reconciliation` (Drive, понад 30 хв). `reason` в evidence:
`readback_never_settles`, `no_reconciliation_row`, `publication_job_unsettled`. Назва класу лишилась
від першої версії; клас покриває обидва сховища.

Google-простори (`storage_backend = drive`) жодна перевірка не обслуговує: рядки з їхнім `team_id` відсікає
`private.vady_apply` (20261231996985), знахідки, відкриті для них, самі закриваються на наступному проході.

## code_locations

- `supabase/migrations/20261231996985_vady_google_spaces_are_not_served.sql` — `private.vady_apply` (фільтр Google-просторів)
- `supabase/migrations/20261231926000_vady_checks_catalog_schedule_leftovers.sql` — `private.vady_check_catalog_r2_reconciliation_stuck`
- `supabase/functions/catalog-updater/worker.ts` — `finalizeImageUses`, «DRIVE_UNAVAILABLE after write»
- `supabase/migrations/20261207169000_catalog_publication_jobs.sql` — `service_claim_catalog_reconciliations`
- `supabase/migrations/20261208100000_catalog_global_pool.sql` — `service_catalog_global_confirm`

## Відомі причини

- 09–10.12: 9 R2-каталогів у 4 просторах «Результат ще не підтверджено» 18 год. lock timeout на
  `catalog_global_images` після запису; звірка вміла лише Drive (inner join на з'єднання Drive).
  Фікс — гілка `fix/r2-catalog-reconciliation`, на цій гілці не викладено.

## Безпечно

- `npm run analytics -- sync <team-id> --json`; item і рядок звірки каталогу.

## Не робити

- Не знімати карантин руками без слова власника: запис раунду не підтверджено.
