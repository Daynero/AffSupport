# catalog.no_recent_success

Рівень 3 · catalogs · WATCHDOG C04 · міграція 20261231923000, 996970

## Що означає

Живий каталог із розкладом не мав успішного оновлення (`team_product_catalogs.last_updated_at`, для
нового — дата створення) довше 2 × інтервал + 1 год. Причина — останній результат:
`latest_failed:<код>`, `latest_partial`, `latest_cancelled`, `no_attempt`. Каталоги з застряглою
спробою (`catalog.attempt_stuck`), на карантині звірки і простори, які зупинив тариф, не входять.

Остання спроба `COMPUTER_SILENT` або з кодом, який виправляє людина (`SOURCE_CHANGED`,
`NEEDS_REAUTH`, `PERMISSION_DENIED`), сюди не веде: це не наше виправляти (996970).

Із прибирачем раундів (931000) каталог, чия остання спроба ще `running`/`unknown`, сюди не
потрапляє: його раунд або закриє прибирач, або покаже `catalog.attempt_stuck`.

Google-простори (`storage_backend = drive`) жодна перевірка не обслуговує: рядки з їхнім `team_id` відсікає
`private.vady_apply` (20261231996985), знахідки, відкриті для них, самі закриваються на наступному проході.

## code_locations

- `supabase/migrations/20261231996985_vady_google_spaces_are_not_served.sql` — `private.vady_apply` (фільтр Google-просторів)
- `supabase/migrations/20261231929700_vady_thresholds_under_self_healing.sql` — вікно самолікування
- `supabase/migrations/20261231996970_vady_only_what_we_can_fix.sql` — `private.vady_check_catalog_no_recent_success` (остання версія)
- `supabase/migrations/20261231923000_vady_checks_catalog_rounds.sql` — перше визначення
- `supabase/functions/catalog-updater/worker.ts` — запис `last_updated_at` / `last_update_error`
- `apps/web/src/team/catalog-updater/CatalogStatusDetails.tsx` — статус каталогу для користувача

## Відомі причини

- 10.12: e8cede75 — 238 год без успіху, бо спроба висить (тепер це C01).
- `SOURCE_CHANGED` / `DRIVE_UNAVAILABLE` — джерело користувача змінилося або недоступне.

## Безпечно

- `npm run analytics -- catalog-updates --json`, `investigate <email власника>` — коди останніх спроб.

## Не робити

- Не міняти налаштування каталогу користувача, щоб «пройшло».
