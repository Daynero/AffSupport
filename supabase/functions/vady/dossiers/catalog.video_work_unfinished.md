# catalog.video_work_unfinished

Рівень 2 · restitch · WATCHDOG C08 · міграція 20261231924000, 996950, 996970, 20270421110000

## Що означає

Робота над відео каталогу не доходить до кінця. Причина — вид:

- `video_set_<стан>` — набір відео не `ready`/`canceled` і без руху 2 год;
- `round_video_request` — запит відео раунду не готовий 2 год, а спроба раунду ще жива;
- `replacement_<стан>` — заміна відео не `confirmed` 30 хв;
- `r2_copy_retiring_overdue` — R2-копія мала піти на видалення годину тому;
- `r2_copy_failed` — R2-копія впала за останні 24 год і ще комусь потрібна: скасована
  (`VIDEO_R2_CANCELED`) і та, чиє відео прибрали (`VIDEO_R2_SOURCE_UNAVAILABLE`, файл у базі не active), не
  рахуються, якщо їх не потребує жоден каталог чи запуск (`private.vady_r2_copy_needed`, 20270421110000).
  Суб'єкт — живий каталог; набір без каталогу — `space:<id>`. Каталоги в кошику не входять.
  Прострочена legacy-черга перезашивки — це `catalog.agent_work_waiting`.

Набори, запити відео раунду і заміни робить комп'ютер: їх видно лише поки він онлайн (claim або probe
за 30 хв); коли він вимкнений чи спить, вади нема (996970). R2-копії — робота сервера, їх видно завжди.

Простори Google Drive (`storage_backend = drive`) заморожені (рішення власника 05.12) і сюди не
потрапляють (996950): знахідки, відкриті для їхніх суб'єктів, самі закриваються на наступному проході.

Із прибирачем раундів (931000) набір і запит відео раунду, що ще в межах його вікна, не кажуться.

Google-простори (`storage_backend = drive`) жодна перевірка не обслуговує: рядки з їхнім `team_id` відсікає
`private.vady_apply` (20261231996985), знахідки, відкриті для них, самі закриваються на наступному проході.

## code_locations

- `supabase/migrations/20270421110000_vady_a_copy_nobody_needs_is_not_work.sql` — `private.vady_check_catalog_video_work_unfinished` (остання версія)
- `supabase/migrations/20261231996985_vady_google_spaces_are_not_served.sql` — `private.vady_apply` (фільтр Google-просторів)
- `supabase/migrations/20261231996970_vady_only_what_we_can_fix.sql` — `private.vady_agent_online`
- `supabase/migrations/20261231996950_vady_drive_spaces_frozen.sql` — `private.vady_drive_space`
- `supabase/migrations/20261231929700_vady_thresholds_under_self_healing.sql` — вікно самолікування
- `supabase/migrations/20261231924000_vady_checks_catalog_video_and_agent.sql` — `private.vady_check_catalog_video_work_unfinished`
- `supabase/migrations/20261207168000_catalog_video_sets.sql` — набори відео
- `supabase/migrations/20261207172000_catalog_updater_video_variants.sql` — запити відео раунду
- `supabase/migrations/20261208110000_catalog_video_replacement.sql` — заміна відео
- `supabase/functions/catalog-video-r2/worker.ts` — R2-копії
- `apps/web/src/team/product-catalog/CatalogVideoReplacementDialog.tsx` — заміна відео в інтерфейсі

## Відомі причини

- 28.12 (76e72ff6): копія без каталогу впала з `VIDEO_R2_SOURCE_UNAVAILABLE`, `attempts = 0`: відео прибрали
  за 23 с після постановки в чергу. Лагодити нічого; з 20270421110000 така копія не знахідка.
- 10.12: набір простору e7bbca1c `preparing` 28 діб (зареєстровано 2/3), без каталогу.
- Проєкція `analytics_catalog_updater_video_requests` лишає `accepted` після закритої спроби — тут
  запит рахується лише при живій спробі, тож цей шум не потрапляє.

## Безпечно

- `npm run analytics -- catalog-video-sets --json`, `catalog-video-r2 --json`.

## Не робити

- Не скасовувати набір, який ще може чекати агент; старі набори без споживача — фаза 4.
