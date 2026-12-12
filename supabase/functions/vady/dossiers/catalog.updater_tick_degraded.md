# catalog.updater_tick_degraded

Рівень 2 · catalogs · від Чо (catalog-flow 2.7б) · міграція 20261231928000

## Що означає

Щохвилинний тік edge-функції `catalog-updater` відповідає 200, але пропускає роботу. Після гілки
Чо `fix/catalog-updater-tick-hardening` крок, що впав, логується («[catalog-updater] step pending»)
і пропускається, а відповідь несе `value.degradedSteps` і `value.drive`. Детектор читає відповіді
тіку з `net._http_response` (pg_net) за 30 хв. Причини:

- `steps:<кроки>` — шість останніх відповідей поспіль мали непорожній `degradedSteps`;
- `drive:<код>` — у всіх відповідях за 15 хв (≥ 2) Drive недоступний. Понад 30 хв — це вже
  `catalog.updater_tick_drive_down` (рівень 3).
  Відповіді без ключа `degradedSteps` (код до викладки гілки Чо) і не-JSON не рахуються.

Не прив'язаний до простору (суб'єкт — не простір), тому фільтр Google-просторів
(20261231996985) його не стосується.

## code_locations

- `supabase/migrations/20261231928000_vady_check_catalog_updater_tick_degraded.sql` — `private.vady_catalog_updater_ticks`, `private.vady_check_catalog_updater_tick_degraded`
- `supabase/functions/catalog-updater/index.ts` — тік: кроки до раундів, `degradedSteps`, `drive` (після гілки Чо; крок — `tickStep` у tick-guards.ts тієї гілки)
- `supabase/migrations/20261206160000_catalog_text_schedule.sql` — `private.invoke_catalog_updater_worker` (виклик через pg_net)
- `scripts/analytics/database-health.ts` — бачить лише HTTP-статус, тому без цього класу деградація тиха

## Відомі причини

- До 2.7б один крок, що впав, давав 5xx усьому тіку, і раунди всіх просторів не відкривались.

## Безпечно

- Логи edge-функції за назвою кроку з причини; `net._http_response` за 30 хв на беті.

## Не робити

- Не вимикати крок, щоб зникла знахідка: він робить чиюсь фонову роботу.
