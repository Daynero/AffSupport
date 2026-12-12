# catalog.schedule_not_opened

Рівень 3 · catalogs · WATCHDOG C02 + C12 · міграція 20261231923000

## Що означає

Живий каталог із розкладом: `next_run_at` минув понад 10 хв тому, а раунд не відкрито; або раунд
відкрито понад 6 год тому, а живої спроби на ньому немає. Причини:

- `not_opened` — відкривач працює для інших каталогів, а цей пропустив;
- `scheduler_silent` — за 30 хв не стартував жоден плановий раунд у всій базі (пульс C12): крон або
  edge-функція оновлювача не працюють;
- `round_held_without_attempt` — item тримає `round_due_at`, а спроба вже закрита або її немає.
  Каталоги з живою спробою (це `catalog.attempt_stuck`), на карантині звірки
  (`catalog.r2_reconciliation_stuck`) і простори, які зупинив тариф, сюди не входять.

Із прибирачем раундів (931000) `round_held_without_attempt` — лише раунд, старший за 6 год 15 хв.

Google-простори (`storage_backend = drive`) жодна перевірка не обслуговує: рядки з їхнім `team_id` відсікає
`private.vady_apply` (20261231996985), знахідки, відкриті для них, самі закриваються на наступному проході.

## code_locations

- `supabase/migrations/20261231996985_vady_google_spaces_are_not_served.sql` — `private.vady_apply` (фільтр Google-просторів)
- `supabase/migrations/20261231929700_vady_thresholds_under_self_healing.sql` — вікно самолікування
- `supabase/migrations/20261231923000_vady_checks_catalog_rounds.sql` — `private.vady_check_catalog_schedule_not_opened`
- `supabase/migrations/20261204160000_catalog_calendar_schedule.sql` — `service_open_catalog_updater_rounds`, `next_catalog_schedule`, `track_catalog_update_round`
- `supabase/functions/catalog-updater/index.ts` — тік оновлювача (крон `wishly-catalog-updater`)
- `supabase/migrations/20261207395000_settle_loops_isolate_rows.sql` — `service_sweep_catalog_updater_rounds`
- `apps/web/src/team/catalog-updater/CatalogUpdaterChip.tsx` — чип оновлювача в шапці

## Відомі причини

- 10.12: e8cede75 — `next_run_at` 30.11, раунд у польоті 10 діб (тепер це C01, не цей клас).
- Пропущений слот ніде не записується: `next_run_at` переїжджає вперед, коли раунд відкривається.

## Безпечно

- `scheduler_silent`: перевірити, чи живі крон-задачі каталогів (на беті — `cron.job_run_details`).
- Читати item: `update_interval`, `next_run_at`, `round_due_at`, `reconciliation_required`.

## Не робити

- Не зсувати `next_run_at` і не скидати `round_due_at` руками без слова власника.
