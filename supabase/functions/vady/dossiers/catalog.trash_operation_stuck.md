# catalog.trash_operation_stuck

Рівень 2 · storage · WATCHDOG C14 · міграція 20261231925000, 996950

## Що означає

Видалення, кошик або очищення не дійшли до фіналу 30 хв (вікно — 14 днів). Причина —
`<дія>:<стан>`, напр. `task_cleanup:waiting`, `bulk_trash:unknown`, `bulk_trash:partial`. Суб'єкт —
простір. Простори Google Drive (`storage_backend = drive`) заморожені (рішення власника 05.12) і сюди не
потрапляють, `task_cleanup` теж (996950): знахідки, відкриті для їхніх суб'єктів, самі закриваються
на наступному проході.
Попри префікс `catalog.`, клас бачить усі файли простору, не лише каталоги.

Google-простори (`storage_backend = drive`) жодна перевірка не обслуговує: рядки з їхнім `team_id` відсікає
`private.vady_apply` (20261231996985), знахідки, відкриті для них, самі закриваються на наступному проході.

## code_locations

- `supabase/migrations/20261231996985_vady_google_spaces_are_not_served.sql` — `private.vady_apply` (фільтр Google-просторів)
- `supabase/migrations/20261231996950_vady_drive_spaces_frozen.sql` — `private.vady_check_catalog_trash_operation_stuck` (остання версія), `private.vady_drive_space`
- `supabase/migrations/20261231925000_vady_checks_catalog_background_queues.sql` — перше визначення
- `supabase/migrations/20261205122000_task_attachment_cleanup.sql` — очищення вкладень завдань
- `supabase/migrations/20261205121000_bulk_trash_receipts.sql` — масове видалення
- `apps/web/src/team/explorer/useBulkTrash.ts` — масове видалення в інтерфейсі
- `apps/web/src/team/workspace/operationAnalytics.ts` — журнал операцій простору

## Відомі причини

- 10.12: 15 `task_cleanup/waiting` простору ff97757f з 07.12; 12 `bulk_trash/unknown` у 5 просторах.
- 09.12 adji.m: очищення всього кошика одним викликом — ймовірно таймаут.
- 13.12: масове видалення 31 каталогу в R2 йшло по одному запиту з вкладки браузера; прихована
  вкладка повзла й закрилась, 19 не надіслано (`bulk_trash:unknown`). Виправлено порціями по 20.
  У квитанції R2 рядки видалених каталогів зникають: `item_count` — те, що лишилось.

## Безпечно

- `npm run analytics -- investigate <email> --json` — операції простору.

## Не робити

- Не видаляти файли руками за користувача.
