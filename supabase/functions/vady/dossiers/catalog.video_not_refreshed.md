# catalog.video_not_refreshed

Рівень 3 · restitch · WATCHDOG C17 · міграція 20261231923000

## Що означає

Каталог з увімкненою перезашивкою за 24 год мав ≥ 2 спроби `partial` («Відео попереднє») і жодного
повного успіху довше доби. Товари оновлюються, відео — ні. Причина — стан задачі перезашивки:
`partial:queued`, `partial:leased`, `partial:no_restitch_job`.

## code_locations

- `supabase/migrations/20261231923000_vady_checks_catalog_rounds.sql` — `private.vady_check_catalog_video_not_refreshed`
- `supabase/migrations/20261230660000_catalog_manual_round_video_deadline.sql` — `defer_catalog_round_videos` (дедлайн → partial)
- `supabase/migrations/20261230640000_catalog_round_video_catchup.sql` — `open_catalog_video_catchups` (наздогін)
- `apps/agent/src/team-bridge/recovery-worker.ts` — Soty на комп'ютері бере перезашивку
- `apps/web/src/team/product-catalog/CatalogRestitchProgress.tsx` — що бачить користувач

## Відомі причини

- 07.12–10.12: 5d204933, c080807a (ec7bc82c) — 24 partial за добу, набір відео кожного раунду
  скасовано за 0 с, задача перезашивки `queued` з 26.11. Гіпотеза: агент-виконавець не бере (C09).

## Безпечно

- Подивитися `catalog.agent_work_waiting` для того ж каталогу і делегування простору.

## Не робити

- Не вимикати перезашивку в профілі користувача.
