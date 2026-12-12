# catalog.attempt_stuck

Рівень 3 · catalogs · WATCHDOG C01 · міграція 20261231923000

## Що означає

Спроба оновлення каталогу в стані `running` або `unknown` понад 2 год. Коли в базі є прибирач
раундів (`private.close_stalled_catalog_rounds`, міграція 931000 гілки catalog-flow) — лише те, чого
він не взяв: раунду більше 6 год 15 хв, або плановий мовчить понад 1 год. Суб'єкт — `attempt:<id>`.
Причина (`cause_key`) — результат і останній етап з `stage_history`, напр. `running:finalizing`.
`item_holds_round = true` означає, що item досі тримає раунд цієї спроби: розклад каталогу стоїть,
нових раундів не буде, доки спробу не закрито. Спроби `unknown` на карантині звірки сюди не
потрапляють — це `catalog.r2_reconciliation_stuck`.

Google-простори (`storage_backend = drive`) жодна перевірка не обслуговує: рядки з їхнім `team_id` відсікає
`private.vady_apply` (20261231996985), знахідки, відкриті для них, самі закриваються на наступному проході.

## code_locations

- `supabase/migrations/20261231996985_vady_google_spaces_are_not_served.sql` — `private.vady_apply` (фільтр Google-просторів)
- `supabase/migrations/20261231923000_vady_checks_catalog_rounds.sql` — `private.vady_check_catalog_attempt_stuck`
- `supabase/migrations/20261231929700_vady_thresholds_under_self_healing.sql` — поріг із прибирачем, `private.vady_round_healing`
- `supabase/functions/catalog-updater/worker.ts` — виконання раунду, етапи `stage_history`
- `supabase/migrations/20261207395000_settle_loops_isolate_rows.sql` — `service_sweep_catalog_updater_rounds` (прибирач)
- `supabase/migrations/20261230660000_catalog_manual_round_video_deadline.sql` — `defer_catalog_round_videos` (дедлайн відео)
- `supabase/migrations/20261204160000_catalog_calendar_schedule.sql` — `service_open_catalog_updater_rounds`
- `apps/web/src/team/catalog-updater/CatalogBackgroundStalledNote.tsx` — що бачить користувач

## Відомі причини

- 30.11–10.12: cc3c1ab4 (каталог e8cede75) висіла на `finalizing` 10 діб; 3f251850, c813b0ab — так само.
  Прибирач закриває лише спроби з порожнім `stage_history` або без раунду; ця форма не має прибирача.
- 09.12 21:15 → 10.12 11:45: 7 планових раундів без перезашивки чекали на `finalizing` 11–14,5 год.
  Дедлайн відео діє лише для варіантних раундів. Гіпотеза: чекали публікацію (не доведено).

## Безпечно

- Читати спробу й item: `npm run analytics -- catalog-updates --json`, `investigate`.
- Перевірити, чи є відкритий набір відео / задача перезашивки на каталозі (evidence `restitch_job_state`).

## Не робити

- Не закривати спробу й не звільняти item руками без слова власника.
- Не перезапускати раунд «ще раз», поки стара спроба тримає раунд: буде дві спроби одного раунду.
