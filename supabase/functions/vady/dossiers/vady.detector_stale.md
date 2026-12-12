# vady.detector_stale

Рівень 3 · vady · міграція 20261231921000, 996900

## Що означає

Детектор мовчить: 30 хв без прогону (прогін раз на 10 хв, серцебиття раз на 30 — три пропущені прогони) (`no_recent_run`) або три останні запуски крон-задачі
`soty-vady-checks` впали (`runs_failing`). Поки так, список вад застарілий, а не чистий.

## code_locations

- `supabase/migrations/20261231996900_vady_detector_every_ten_minutes.sql` — `private.vady_heartbeat` (остання версія), розклад задач
- `supabase/migrations/20261231921000_vady_heartbeat_and_schedule.sql` — перше визначення
- `supabase/migrations/20261231996800_vady_retention.sql` — добове очищення даних Вад (14 днів)
- `supabase/migrations/20261231920000_vady_foundation.sql` — `private.vady_run_checks`

## Відомі причини

- Таймаут 30 с на прогін; крон-задача зникла.
- Дані Вад зберігаються 14 днів: знахідка, що зникла понад 14 діб тому, видалена, і якщо вада повернеться, це нова знахідка (`new`), без пам'яті про `fixed`/`ignored`.

## Безпечно

- `cron.job_run_details` для `soty-vady-checks` (на беті), `analytics_vady_runs`.

## Не робити

- Не прибирати серцебиття, щоб замовкло.
