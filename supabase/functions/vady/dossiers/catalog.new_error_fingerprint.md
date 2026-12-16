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
- `workspace:receipt` — не окрема помилка: це діагностика масового видалення й відновлення
  (`operationAnalytics.ts`). Крок і код — у `source_kind` та `error_code` події; дивись
  `catalog.trash_operation_stuck`.

## Безпечно

- `npm run analytics -- diagnose <fingerprint> --json`, `investigate <email>`.

## Не робити

- Не класти в evidence чи звіт тексти подій — лише коди.
