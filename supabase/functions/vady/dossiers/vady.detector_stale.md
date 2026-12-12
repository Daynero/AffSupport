# vady.detector_stale

Рівень 3 · vady · міграція 20261231921000

## Що означає

Детектор мовчить: 20 хв без прогону (`no_recent_run`) або три останні запуски крон-задачі
`soty-vady-checks` впали (`runs_failing`). Поки так, список вад застарілий, а не чистий.

## code_locations

- `supabase/migrations/20261231921000_vady_heartbeat_and_schedule.sql` — `private.vady_heartbeat`, розклад задач
- `supabase/migrations/20261231920000_vady_foundation.sql` — `private.vady_run_checks`

## Відомі причини

- Таймаут 30 с на прогін; крон-задача зникла.

## Безпечно

- `cron.job_run_details` для `soty-vady-checks` (на беті), `analytics_vady_runs`.

## Не робити

- Не прибирати серцебиття, щоб замовкло.
