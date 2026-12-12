# catalog.consecutive_failures

Рівень 2 · catalogs · WATCHDOG C05 · міграція 20261231923000, 996000, 996970

## Що означає

Після останнього успіху живого каталогу ≥ 3 спроби поспіль закінчились `failed`, `partial`,
`cancelled` або `unknown` (ручне скасування не рахується), остання — за 7 днів. Причина — останній
результат: `failed:<код>`, `partial`, `cancelled`, `unknown`. `band` — 3+ / 10+ / 30+, `codes` — усі
коди хвоста. Каталог з перезашивкою, що лише `partial` добу, — це `catalog.video_not_refreshed`.
Раунд `partial` із `actual_changes._videoKeptReason` = одним із семи нейтральних причин (`private.vady_neutral_kept_reasons()`: `RESTITCH_IN_PROGRESS`,
`RESTITCH_UNCHANGED`, `RESTITCH_INTERVAL`, `COMPUTER_SILENT`, `VIDEO_NOT_READY`, `PUBLICATION_HELD`,
`RESTITCH_STORAGE_FULL`; список доповнює нова міграція) не невдача і не `partial`, а
успіх — з нього рахується хвіст (996000). Без ключа або з іншою причиною — як раніше.
Раунд з кодом, який виправляє людина (`SOURCE_CHANGED`, `NEEDS_REAUTH`, `PERMISSION_DENIED`), —
не невдача і не успіх: хвіст його пропускає (996970, `private.vady_user_failure_codes`). Збій
перезашивки варіації (`actual_changes._restitchFailedAt` з кодом, напр. `RESTITCH_AUDIO_MISSING`)
лишає раунд невдачею за будь-якої причини.

Google-простори (`storage_backend = drive`) жодна перевірка не обслуговує: рядки з їхнім `team_id` відсікає
`private.vady_apply` (20261231996985), знахідки, відкриті для них, самі закриваються на наступному проході.

## code_locations

- `supabase/migrations/20261231996985_vady_google_spaces_are_not_served.sql` — `private.vady_apply` (фільтр Google-просторів)
- `supabase/migrations/20261231996000_vady_kept_video_is_not_a_failure.sql` — `private.vady_catalog_failure_tails` (остання версія)
- `supabase/migrations/20261231923000_vady_checks_catalog_rounds.sql` — `private.vady_check_catalog_consecutive_failures`
- `supabase/functions/catalog-updater/worker.ts` — результат і `failure_code` спроби
- `apps/web/src/team/catalog-updater/CatalogUpdaterRow.tsx` — рядок каталогу в списку

## Відомі причини

- 07.12–10.12: 5d204933, c080807a (простір ec7bc82c) — 31 і 29 `partial` поспіль: відео не перезашите.
- 2c438b52 — `partial` + `SOURCE_CHANGED`: джерело користувача.

## Безпечно

- Розібрати коди: `npm run analytics -- diagnose <fingerprint>`, `catalog-updates --json`.

## Не робити

- Не вимикати розклад користувача без його згоди.
