# catalog.schedule_slots_missed

Рівень 2 · catalogs · WATCHDOG C03 · міграція 20261231923000

## Що означає

За останні 24 год слот розкладу (`next_run_at − k × інтервал`, і минулі слоти після застряглого
`next_run_at`) пройшов без старту планового раунду у вікні слот − 5 хв … слот + min(інтервал, 2 год).
Звітує каталог із ≥ 2 пропусками (щоденний/тижневий — з 1). Слоти, ближчі за інтервал до зміни
розкладу, не рахуються. Причина: `previous_round_running` — у момент слоту ще йшла попередня
спроба; `not_started` — нічого не йшло. `missed_band` — 1 / 2+ / 5+ / 10+.

Із прибирачем раундів (931000) слот, над яким стоїть раунд у межах його вікна (до 6 год 15 хв;
плановий — поки не мовчить 1 год), не рахується.

Google-простори (`storage_backend = drive`) жодна перевірка не обслуговує: рядки з їхнім `team_id` відсікає
`private.vady_apply` (20261231996985), знахідки, відкриті для них, самі закриваються на наступному проході.

## code_locations

- `supabase/migrations/20261231996985_vady_google_spaces_are_not_served.sql` — `private.vady_apply` (фільтр Google-просторів)
- `supabase/migrations/20261231929700_vady_thresholds_under_self_healing.sql` — вікно самолікування
- `supabase/migrations/20261231923000_vady_checks_catalog_rounds.sql` — `private.vady_check_catalog_schedule_slots_missed`
- `supabase/migrations/20261204160000_catalog_calendar_schedule.sql` — `service_open_catalog_updater_rounds` (раунд не відкривається, поки висить попередній)
- `supabase/migrations/20261204170000_catalog_settings_journal.sql` — журнал змін розкладу
- `apps/web/src/team/catalog-updater/catalogSchedulePreview.ts` — як розклад показано користувачу

## Відомі причини

- 09.12 21:45 → 10.12 09:45: 7 каталогів, 37 слотів (X03: 82 % вчасно). Причина — висіли
  попередні раунди на `finalizing` (див. `catalog.attempt_stuck`).
- Сітка — реконструкція: календарний розклад (дні тижня) може дати хибний пропуск.

## Безпечно

- Порівняти зі спробами каталогу: `npm run analytics -- catalog-updates --json`.

## Не робити

- Не «доганяти» пропущені слоти ручними запусками: пропущене не повертається, а черга росте.
