# catalog.consecutive_failures

Рівень 2 · catalogs · WATCHDOG C05 · міграція 20261231923000

## Що означає

Після останнього успіху живого каталогу ≥ 3 спроби поспіль закінчились `failed`, `partial`,
`cancelled` або `unknown` (ручне скасування не рахується), остання — за 7 днів. Причина — останній
результат: `failed:<код>`, `partial`, `cancelled`, `unknown`. `band` — 3+ / 10+ / 30+, `codes` — усі
коди хвоста. Каталог з перезашивкою, що лише `partial` добу, — це `catalog.video_not_refreshed`.

## code_locations

- `supabase/migrations/20261231923000_vady_checks_catalog_rounds.sql` — `private.vady_catalog_failure_tails`, `private.vady_check_catalog_consecutive_failures`
- `supabase/functions/catalog-updater/worker.ts` — результат і `failure_code` спроби
- `apps/web/src/team/catalog-updater/CatalogUpdaterRow.tsx` — рядок каталогу в списку

## Відомі причини

- 07.12–10.12: 5d204933, c080807a (простір ec7bc82c) — 31 і 29 `partial` поспіль: відео не перезашите.
- 2c438b52 — `partial` + `SOURCE_CHANGED`: джерело користувача.

## Безпечно

- Розібрати коди: `npm run analytics -- diagnose <fingerprint>`, `catalog-updates --json`.

## Не робити

- Не вимикати розклад користувача без його згоди.
