# catalog.publication_overdue

Рівень 3 · catalogs · WATCHDOG C07 · міграція 20261231924000

## Що означає

Посилання відео каталогу мали бути опубліковані й не опубліковані: остання задача публікації
`waiting`/`blocked` і запланований `due_at` минув на 15 хв, або негайна публікація стоїть 30 хв;
або доставка політики не підтверджена (`legacy_delivery_unverified`) понад 30 хв. Коли є самоповтор (`private.retry_stale_catalog_publications`, міграція 940000), `blocked:stale_job`
кажуть, лише якщо Вади бачать його понад 1 год або всі 3 повтори витрачені. Причина:
`blocked:<blocked_reason>` (напр. `blocked:stale_job`), `waiting:scheduled`, `waiting:immediate`,
`legacy_unverified`. Каталоги в кошику не входять.

Google-простори (`storage_backend = drive`) жодна перевірка не обслуговує: рядки з їхнім `team_id` відсікає
`private.vady_apply` (20261231996985), знахідки, відкриті для них, самі закриваються на наступному проході.

## code_locations

- `supabase/migrations/20261231996985_vady_google_spaces_are_not_served.sql` — `private.vady_apply` (фільтр Google-просторів)
- `supabase/migrations/20261231924000_vady_checks_catalog_video_and_agent.sql` — `private.vady_check_catalog_publication_overdue`
- `supabase/migrations/20261231929700_vady_thresholds_under_self_healing.sql` — година на самоповтор (`private.vady_waiting`)
- `supabase/migrations/20261207169000_catalog_publication_jobs.sql` — задачі і політики публікації
- `supabase/migrations/20261207400400_catalog_unverifiable_publication_closes.sql` — `close_unverifiable_catalog_publications` (unknown → blocked stale_job)
- `supabase/migrations/20261207176000_catalog_video_cell_publication.sql` — `service_requeue_catalog_publication_cell_jobs` (повтор лише writer_unsupported)
- `supabase/functions/catalog-updater/publication-lane.ts` — виконання публікації
- `apps/web/src/team/product-catalog/CatalogPublicationBlockedNote.tsx` — що бачить користувач

## Відомі причини

- 02.12 22:00: 4 каталоги простору e81df50b — `blocked/stale_job`, посилань немає 7,5 доби.
  Після `stale_job` «наступна публікація перепише клітинки», але для запланованої наступної немає.

## Безпечно

- `npm run analytics -- catalog-publications --json` — стан задачі, ревізії, причина.

## Не робити

- Не публікувати повторно руками без слова власника.
- Не писати свого повтору: `stale_job` повторює механізм catalog-flow; тут видно лише те, чого він
  не взяв (held, ціль недоступна, 3 повтори витрачені).
