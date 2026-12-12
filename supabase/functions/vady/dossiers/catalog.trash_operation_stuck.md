# catalog.trash_operation_stuck

Рівень 2 · storage · WATCHDOG C14 · міграція 20261231925000

## Що означає

Видалення, кошик або очищення не дійшли до фіналу 30 хв (вікно — 14 днів). Причина —
`<дія>:<стан>`, напр. `task_cleanup:waiting`, `bulk_trash:unknown`, `bulk_trash:partial`. Суб'єкт —
простір. Попри префікс `catalog.`, клас бачить усі файли простору, не лише каталоги.

## code_locations

- `supabase/migrations/20261231925000_vady_checks_catalog_background_queues.sql` — `private.vady_check_catalog_trash_operation_stuck`
- `supabase/migrations/20261205122000_task_attachment_cleanup.sql` — очищення вкладень завдань
- `supabase/migrations/20261205121000_bulk_trash_receipts.sql` — масове видалення
- `apps/web/src/team/explorer/useBulkTrash.ts` — масове видалення в інтерфейсі
- `apps/web/src/team/workspace/operationAnalytics.ts` — журнал операцій простору

## Відомі причини

- 10.12: 15 `task_cleanup/waiting` простору ff97757f з 07.12; 12 `bulk_trash/unknown` у 5 просторах.
- 09.12 adji.m: очищення всього кошика одним викликом — ймовірно таймаут.

## Безпечно

- `npm run analytics -- investigate <email> --json` — операції простору.

## Не робити

- Не видаляти файли руками за користувача.
