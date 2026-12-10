# catalog.publication_overdue

Рівень 3 · catalogs · WATCHDOG C07 · міграція 20261231924000

## Що означає

Посилання відео каталогу мали бути опубліковані й не опубліковані: остання задача публікації
`waiting`/`blocked` і запланований `due_at` минув на 15 хв, або негайна публікація стоїть 30 хв;
або доставка політики не підтверджена (`legacy_delivery_unverified`) понад 30 хв. Причина:
`blocked:<blocked_reason>` (напр. `blocked:stale_job`), `waiting:scheduled`, `waiting:immediate`,
`legacy_unverified`. Каталоги в кошику не входять.

## code_locations

- `supabase/migrations/20261231924000_vady_checks_catalog_video_and_agent.sql` — `private.vady_check_catalog_publication_overdue`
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

- Не публікувати повторно руками без слова власника (самоповтор `stale_job` — фаза 4).
