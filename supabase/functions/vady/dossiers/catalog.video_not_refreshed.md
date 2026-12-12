# catalog.video_not_refreshed

Рівень 3 · restitch · WATCHDOG C17 · міграція 20261231923000, 996000, 996970

## Що означає

Каталог з увімкненою перезашивкою за 24 год мав ≥ 2 спроби `partial` («Відео попереднє») і жодного
повного успіху довше доби. Товари оновлюються, відео — ні. Причина — стан задачі перезашивки:
`partial:queued`, `partial:leased`, `partial:no_restitch_job` (Drive).

Простір R2 не має задач перезашивки (`catalog_restitch_jobs`) за дизайном, тому для нього причина
завжди `partial:no_video_replacement` — вона нічого не стверджує про задачі: відео просто не
замінено. Раунд `partial` із `_videoKeptReason` = одним із семи нейтральних причин (`private.vady_neutral_kept_reasons()`: `RESTITCH_IN_PROGRESS`,
`RESTITCH_UNCHANGED`, `RESTITCH_INTERVAL`, `COMPUTER_SILENT`, `VIDEO_NOT_READY`, `PUBLICATION_HELD`,
`RESTITCH_STORAGE_FULL`; список доповнює нова міграція) не вада: він не рахується ні `partial`, ні
невдачею, а вважається успіхом (996000).
Раунд з кодом, який виправляє людина (`SOURCE_CHANGED`, `NEEDS_REAUTH`, `PERMISSION_DENIED`), —
не невдача і не успіх: хвіст його пропускає (996970, `private.vady_user_failure_codes`). Збій
перезашивки варіації (`actual_changes._restitchFailedAt` з кодом, напр. `RESTITCH_AUDIO_MISSING`)
лишає раунд невдачею за будь-якої причини.

Google-простори (`storage_backend = drive`) жодна перевірка не обслуговує: рядки з їхнім `team_id` відсікає
`private.vady_apply` (20261231996985), знахідки, відкриті для них, самі закриваються на наступному проході.

## code_locations

- `supabase/migrations/20261231996985_vady_google_spaces_are_not_served.sql` — `private.vady_apply` (фільтр Google-просторів)
- `supabase/migrations/20261231996000_vady_kept_video_is_not_a_failure.sql` — `private.vady_check_catalog_video_not_refreshed`, `private.vady_catalog_failure_tails` (остання версія)
- `supabase/migrations/20261231923000_vady_checks_catalog_rounds.sql` — перше визначення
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
