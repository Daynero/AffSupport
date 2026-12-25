# Tasks: 086 — зашивка відео в кінець ролика

**Input**: [spec.md](spec.md), [plan.md](plan.md). Тести — разом із кожною фазою (vitest
single-fork через `perf-team/heavy.sh`; SQL — на беті через psql).

## Phase 1: Контракт (shared)

- [x] T001 `packages/shared/src/team/restitch.ts`: `RestitchEndKind`, `TeamRestitchDefaults.endKind?`
      (parse: лише `'video'` зберігається, інше → відсутнє), `RestitchTailVideo` (`source: 'space' |
  'global'`, `materialId | videoId`, `contentId`, `sizeBytes`, `durationSeconds | null`,
      `transfer`), `parseRestitchTailVideos`, `RESTITCH_TAIL_VIDEO_CAPABILITY = 1`, коди помилок
      `TAIL_VIDEO_*` у `stitch-errors.ts` + тести.
- [x] T002 `packages/shared/src/team/launches.ts` (+ `launches/validation|revisions|persistence|
  defaults-merge|fields`): `catalog.restitchTail?: 'image' | 'video'` + тести.
- [x] T003 `packages/shared/src/types.ts`: `VideoAsset`, `ImageEmbeddingSettings.endKind`,
      `endVideos`, `JobImageEmbedding.endVideo`, патч і нормалізація + тести.

## Phase 2: База (US1, US2, US3, US5)

- [x] T010 `20270108100000_restitch_end_kind.sql` (колонки, якірні заміни setter-ів і
      `effective_restitch_defaults_json`, `endKind` лише при `'video'`) + ROLLBACK.md.
- [x] T011 `20270108110000_restitch_tail_videos.sql` (пул, квитки, `restitch_pool_videos_r2`,
      `restitch_pool_videos`, `service_draw_restitch_tail_videos`, квитки, `admin_restitch_global_videos`) + ROLLBACK.md.
- [x] T012 SQL-тест (зроблено на PGlite: `tests/restitch-tail-videos-sql.test.ts`, не pgTAP): дайджест наявних налаштувань не змінився; `endKind`
      зберігається власником/учасником; розіграш: свої → загальні; квиток спрацьовує N разів і
      протухає; RLS закриває таблиці.
- [x] T013 Накотити на беті через psql + `schema_migrations`; оновити `database.types.ts`.

## Phase 3: Сервер (US1, US3)

- [x] T020 `space-storage`: `drawTailVideos` + квитки в `claimSpaceCatalogVariantJob` (лише з
      `tailVideo` у тілі й `endKind === 'video'`) + тести.
- [x] T021 `space-storage`: маршрути `/agent/tail` (Range-читання `tail/v1/<id>`) і
      `/agent/tail-global` + тести.
- [x] T022 `drive-ops` запуски: `restitchTail` → `endKind` у заморожених налаштуваннях набору R2;
      перевірити acceptance-порівняння + тести.

## Phase 4: Агент — двигун хвоста (US1, US3)

- [x] T030 `stitcher/tail-video.ts` (probe, кеш підгонки з межею, підгонка, точні кадри, петля,
      тиша) + тести на реальному ffmpeg із згенерованими кліпами (к/с 25→30, 60→24, верт./гориз.,
      петля, обрізання).
- [x] T031 `team-bridge/tail-video-reader.ts` (127.0.0.1, Range, блоки 4 МіБ, кеш 3 ГіБ LRU) +
      тести (читає лише префікс; межа кешу).
- [x] T032 `team-bridge/tail-video-refusals.ts` + тести.
- [x] T033 `stitcher/pipeline.ts` + `team-bridge/restitch.ts`: кандидати по черзі, запасна картинка,
      `tail`-підсумок, `tailVideo: 1` у claim + тести (зламане → наступне → загальне → картинка).
- [x] T034 Аналітика варіації: `tailKind/tailSource/tailFailures/tailPrepareMs/tailFitCacheHit`.

## Phase 5: Веб — простір і каталоги (US1, US2)

- [x] T040 Потрійний `SegmentedControl` замість Switch у LaunchEditor, QuickCatalogs,
      CreateProductCatalogDialog, LaunchCatalogVideoFields; огляд запуску; Drive — два варіанти.
- [x] T041 «Фінал»: `SegmentedControl` «Картинка · Відео», `RestitchForm.endKind`, збереження,
      кеш налаштувань.
- [x] T042 Пул «Фіналу»: відео у виборі, «Додати файли», «зображень · відео», плитка загального пулу.
- [x] T043 Локалі (усі файли `apps/web/src/locales`), тести компонентів, `/design` без змін.

## Phase 6: Компресор (US4)

- [x] T050 Агент: сховище відео фіналу, маршрути, `freezeImageEmbedding`, `encodeWithHeldScreen` з
      `buildTailVideoSegment`, запасний шлях на загальний пул + тести.
- [x] T051 Веб: `ImageEmbeddingSection` — перемикач, дроп відео, список відео + тести.

## Phase 7: Пул, беті, звіт (US5)

- [x] T060 `scripts/restitch-global-videos.mjs` + `npm run analytics -- tail-videos`.
- [x] T061 Тестовий пул беті (3 відео).
- [x] T062 Гейти: format, lint, typecheck, пов'язані тести (heavy.sh), дизайн-фенси.
- [x] T063 (зламане своє відео наживо не проклікано — покрито тестами відмов) Проклікати на беті 1440×800: «Фінал» → Відео, каталог з «Зашити відео», свій + зламаний
      файл, компресор; звук у Chrome/Safari; скріни в `~/Downloads`.
- [x] T064 `REPORT.md` у `fleur/end-video-pool/`.

## Залежності

Phase 1 → (2, 4, 5 паралельно) → 3 (потребує 2) → 6 (потребує 4) → 7.
