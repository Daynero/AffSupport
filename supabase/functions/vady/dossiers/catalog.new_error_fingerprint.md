# catalog.new_error_fingerprint

Рівень 1 · catalogs · WATCHDOG C11 · міграція 20261231925000

## Що означає

Відбиток помилки (`error_fingerprint` = `<tool>:<stage>:<code>`) за 24 год або новий (≥ 3 події чи
≥ 2 користувачі, а за попередні 14 днів — 0), або зростає (≥ 10 подій і втричі більше середньої
доби). Причина — сам відбиток (finding на кожен). Суб'єкти — користувачі `user:<id>` (подія не має
простору). Попри префікс `catalog.`, клас бачить усі відбитки, не лише каталожні.

Не прив'язаний до простору (суб'єкт — не простір), тому фільтр Google-просторів
(20261231996985) його не стосується.

## code_locations

- `supabase/migrations/20261231925000_vady_checks_catalog_background_queues.sql` — `private.vady_check_catalog_new_error_fingerprint`
- `scripts/analytics/code-map.ts` — де виникає кожен відбиток (`lookupCodeLocations`)
- `apps/web/src/analytics/errors.ts` — як веб складає відбиток

## Відомі причини

- 10.12: `team:library:SOURCE_CHANGED` — 6 подій, 1 користувач, новий.
- 18.12: `team:library:INVALID_INPUT` — «Зберегти» у редакторі таблиці каталогу (`feature=catalog_manager`,
  `action=save_requested`) тричі поспіль. Редактор пропускав табуляцію в ID і назві (рядок, вставлений
  з таблиці), а база її відхиляє; ще він не рахував ліміт у 400 змін на одне збереження. Обидва виправлено
  у вебі. Ознака: у `analytics_catalog_sheet_edits` немає запису — відмова до створення правки.
- 18.12: `members:members_list:WORKSPACE_READ_TIMEOUT` (і `team:read:WORKSPACE_READ_TIMEOUT`) — клієнтський
  15-секундний дедлайн читання, не база: `list_team_members` середнє 15 мс, максимум 518 мс, а ті самі
  3–4 комп'ютери дають по 37–129 таймаутів на добу. Причину не доведено. З 1.8.6 подія `team:read` несе
  `source_kind` (запит: `rpc:<назва>`, `fn:<назва>`, `rest:<таблиця>`, `unnamed`, `none`),
  `action_identifier` (фаза: `session`, `before_send`, `awaiting_response`, `answered`, `refresh`,
  `retry_…`, `no_request`), `duration_ms` (скільки чекав) і `attempt_number` (скільки запитів сторінки
  було без відповіді). `flow_step` лишається `read_<видно|сховано>_<онлайн|офлайн>`. Шукай причину за ними.
- `workspace:receipt` — не окрема помилка: це діагностика масового видалення й відновлення
  (`operationAnalytics.ts`). Крок і код — у `source_kind` та `error_code` події; дивись
  `catalog.trash_operation_stuck`.

## Безпечно

- `npm run analytics -- diagnose <fingerprint> --json`, `investigate <email>`.

## Не робити

- Не класти в evidence чи звіт тексти подій — лише коди.
