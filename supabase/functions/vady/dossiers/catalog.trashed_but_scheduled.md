# catalog.trashed_but_scheduled

Рівень 2 · catalogs · WATCHDOG C15 · міграція 20261231926000

## Що означає

Таблиця каталогу або його відео в кошику (каталог неактивний), а розклад оновлень лишився: раунди
відкриваються і падають. Причина: `video_trashed`, `catalog_trashed`, `catalog_missing`,
`catalog_unlinked`. `since` — коли каталог став неактивним (журнал налаштувань). Коли є утримання розкладу
(`private.settle_catalog_schedule_holds`, міграція 933000), кажуть лише про розклад, що тримається
понад 10 хв відтоді, як його побачили Вади.

Google-простори (`storage_backend = drive`) жодна перевірка не обслуговує: рядки з їхнім `team_id` відсікає
`private.vady_apply` (20261231996985), знахідки, відкриті для них, самі закриваються на наступному проході.

## code_locations

- `supabase/migrations/20261231996985_vady_google_spaces_are_not_served.sql` — `private.vady_apply` (фільтр Google-просторів)
- `supabase/migrations/20261231926000_vady_checks_catalog_schedule_leftovers.sql` — `private.vady_check_catalog_trashed_but_scheduled`
- `supabase/migrations/20261231929700_vady_thresholds_under_self_healing.sql` — 10 хв на утримання (`private.vady_waiting`)
- `supabase/migrations/20261204160000_catalog_calendar_schedule.sql` — `service_open_catalog_updater_rounds` (не перевіряє, чи каталог живий)
- `supabase/migrations/20261205100000_tariff_catalog_recovery.sql` — `catalog_settings_observation` (isActive)
- `apps/web/src/team/catalog-updater/useCatalogManagerTrash.tsx` — кошик у менеджері каталогів

## Відомі причини

- 09.12 20:01: 5 каталогів простору 2febab06 — відео в кошику, кожні 2 год `failed SOURCE_CHANGED`,
  40 збоїв і 41 запит відео `accepted`.

## Безпечно

- Перевірити `lifecycle` таблиці й відео; відновлення з кошика поверне каталог сам.

## Не робити

- Не змінювати розклад користувача; паузу ставить механізм catalog-flow. Якщо знахідка є попри
  нього — дивитися `private.settle_row_failures` з `catalog_schedule_hold` і оренду item.
