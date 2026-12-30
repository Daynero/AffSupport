# catalog.new_error_fingerprint

Рівень 1 · catalogs · WATCHDOG C11 · міграція 20261231925000

## Що означає

Відбиток помилки (`error_fingerprint` = `<tool>:<stage>:<code>`) за 24 год або новий (≥ 3 події чи
≥ 2 користувачі, а за попередні 14 днів — 0), або зростає (≥ 10 подій і втричі більше середньої
доби). Причина — сам відбиток (finding на кожен). Суб'єкти — користувачі `user:<id>` (подія не має
простору, тож фільтр Google-просторів 20261231996985 її не стосується). Клас бачить усі відбитки, не лише каталожні.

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
- 20.12: `auth:library:PROFILE_REFRESH_TIMEOUT` — оновлення профілю на focus/visible, клієнтський обрив 10 с;
  база читає `profiles` за 0,08 мс, збій без впливу (24 з 32 відновились за 5 хв). З 1.8.6 `operation_failed`
  (`flow_step=auth_profile_refresh`) несе `action_identifier` (фаза: `awaiting_response`, `before_send`,
  `no_request`, …), `attempt_number` (запитів сторінки без відповіді) і `feature_identifier`
  (`profile_<visible|hidden>_<online|offline>`). Шукай причину за ними; `source_kind` лишається focus/visible.
- 21.12: `transcription:input:AUDIO_EXTRACT_FAILED` — не регресія: 12 подій, 3 користувачі з 15.10 (детектор
  побачив «новим», бо за 14 днів до цього було 0). Один користувач (Windows x64) запустив кілька файлів
  поспіль, 4 впали за секунду; людина бачить «The audio track could not be prepared». До 1.8.6 аналітика
  не відрізняла файл без звуку від пошкодженого. З 1.8.6: файл без звукової доріжки (ffprobe) дає
  `transcription:input:NO_AUDIO_TRACK` («У файлі немає звуку»), а кожна помилка транскрипції несе
  `action_identifier` = причина (`no_audio_stream`, `input_moov_missing`, `input_invalid_data`,
  `input_not_found`, `input_access_denied`, `input_io_error`, `decoder_unsupported`, `exit_nonzero`…).
  Шукай причину за ними; це введення користувача, не дефект.
- 30.12: `team:library:AGENT_REQUIRED` — вада агента 1.8.5, виправлена з 1.8.6 (9f706f1fb). Одна людина, 25 відмов
  «Оновити» за 24 хв при запущеній Soty: після «Вийти» і нового входу агент не міг підтвердити на сервері відкликання
  старого дозволу фонової роботи й тримав простір у `retiring`. Ознака в журналі агента: `recovery_retirement` зі
  `stage=pending_server` без `local_complete`. Код не новий: був 02–03.12, а перевірка дивиться лише 14 днів назад.
- 30.12: `tasks:task_list:TEAM_TRANSPORT_UNAVAILABLE` — розсипані обриви зв'язку, давні. З 1.8.6 один обрив = до 3 подій,
  тому з 20270424100000 «зростає» тут = троє людей за 10 хв, одна людина в 6 різних годинах або 10 людей за добу (і ×3).
- `workspace:receipt` — не помилка, а діагностика масового видалення й відновлення (`operationAnalytics.ts`).
  Крок і код — у `source_kind` та `error_code` події; дивись `catalog.trash_operation_stuck`.

## Безпечно

- `npm run analytics -- diagnose <fingerprint> --json`, `investigate <email>`.

## Не робити

- Не класти в evidence чи звіт тексти подій — лише коди.
