# catalog.creation_closed_while_agent_working

Рівень 2 · catalogs · міграція 20261231929750

## Що означає

Створення каталогу сервер закрив із кодом `AGENT_REQUIRED` («комп'ютер не відповідає»), а комп'ютер
насправді працював. Ознаки — протягом 2 год після закриття і не після «Повторити»: набір варіацій
став `ready` (`set_ready`), або в журналі агента є етапи пайплайна чи варіації цієї роботи
(`first_work_at`, `work_codes`). Суб'єкт — `creation:<intent_id>`, причина — чиє створення:
`launch`, `quick`, `standalone`. Знахідка тримається 7 днів від закриття. Без таблиці
`private.creation_closures` (міграція 935000 гілки catalog-flow) клас мовчить.

Причина збою: агент рендерить роботу, віддану відкритою сторінкою, без серцебиття; відео довше за
30 хв виглядає для сервера як мертвий комп'ютер (правило міграції 939600).

Google-простори (`storage_backend = drive`) жодна перевірка не обслуговує: рядки з їхнім `team_id` відсікає
`private.vady_apply` (20261231996985), знахідки, відкриті для них, самі закриваються на наступному проході.

## code_locations

- `supabase/migrations/20261231996985_vady_google_spaces_are_not_served.sql` — `private.vady_apply` (фільтр Google-просторів)
- `supabase/migrations/20261231929750_vady_check_catalog_creation_closed_while_agent_working.sql` — перевірка
- `supabase/migrations/20261226290000_space_storage_catalog_variant_stalled_runs.sql` — `private.space_catalog_variant_run_life`
- `apps/agent/src/team-bridge/catalog-variant-executor.ts` — виконання варіацій і записи `catalog_variant_stage`
- `apps/agent/src/stitcher/pipeline.ts` — записи `pipeline_stage_started` / `_completed`

## Відомі причини

- Один рендер понад 30 хв на комп'ютері без фонової роботи (описано в міграції 939600).

## Безпечно

- Читати `analytics_catalog_creation_closures` і журнал агента людини за проміжок після `closed_at`.
- Перевірити, чи каталог зрештою з'явився і чи людина натискала «Повторити».

## Не робити

- Не відкривати закриття і не повторювати створення за людину.
- Не збільшувати 30 хв тут: поріг належить catalog-flow; передати йому знахідку.
