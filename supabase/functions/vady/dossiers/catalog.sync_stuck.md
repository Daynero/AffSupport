# catalog.sync_stuck

Рівень 2 · storage · WATCHDOG C13 · міграція 20261231925000, 996980

## Що означає

Задача синхронізації сховища (Drive) не у фіналі й стоїть. Причина: `no_progress_runs` (≥ 5
прогонів без прогресу), `lease_expired` (оренда прострочена 5 хв і повтор не заплановано),
`no_progress` (30 хв без прогресу). Суб'єкт — простір.
Простори Google Drive (`storage_backend = drive`) сюди не потрапляють (996980): синк Google вимикається
(1.8.5), його задачі стоять за задумом; знахідки, відкриті для них, самі закриваються на наступному проході.

Google-простори (`storage_backend = drive`) жодна перевірка не обслуговує: рядки з їхнім `team_id` відсікає
`private.vady_apply` (20261231996985), знахідки, відкриті для них, самі закриваються на наступному проході.

## code_locations

- `supabase/migrations/20261231996985_vady_google_spaces_are_not_served.sql` — `private.vady_apply` (фільтр Google-просторів)
- `supabase/migrations/20261231996980_vady_sync_stuck_leaves_drive_spaces.sql` — `private.vady_check_catalog_sync_stuck` (остання версія)
- `supabase/migrations/20261231925000_vady_checks_catalog_background_queues.sql` — перше визначення
- `supabase/functions/catalog-sync/worker.ts` — виконання синку
- `supabase/migrations/20261022100000_sync_replay_fencing.sql` — оренди, `no_progress_runs`
- `apps/web/src/team/workspace/SpaceHealth.tsx` — рядок сховища в стані простору

## Відомі причини

- На 10.12 — 0. Простори Google заморожені: Drive не лагодимо, зламане вимикаємо.

## Безпечно

- `npm run analytics -- sync <team-id> --json`.

## Не робити

- Не перезапускати синк Drive-простору без слова власника.
