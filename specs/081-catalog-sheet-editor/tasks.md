# Tasks: 081 Редактор таблиці каталогу

**Input**: spec.md, plan.md, research.md, data-model.md, contracts/catalog-sheet.md

## Phase 1: Основа (блокує все)

- [ ] T001 Типи й правила значень: `packages/shared/src/team/catalog-sheet.ts` (колонки, `validateSheetValue`, парсери запиту/відповіді читання, збереження, статусу) + експорт у `packages/shared/src/team/index.ts`.
- [ ] T002 Міграція `supabase/migrations/20261227400000_catalog_sheet_editor.sql`: `team_catalog_sheet_pins`, `private.catalog_sheet_edits`, fence-тригери, RPC з contracts, `analytics_catalog_sheet_edits`. Без власних `begin/commit`.
- [ ] T003 `_shared/catalog-sheet.ts`: індекси колонок, `applySheetPins(rows, pins, {kind})` → autos, `patchFeedRows`, `driveCellUpdates` (групування суміжних рядків колонки).
- [ ] T004 `_shared/drive.ts`: `readNativeCatalogBlock` (одне `batchGet` A1:H{n}, FORMULA, tolerant); `marker` у `writeNativeSpreadsheetCells` необов'язковий.

## Phase 2: US1 + US2 + US3 — читання, правка, повернення, прибрати (P1/P2)

- [ ] T005 [US1] `drive-ops/catalog-sheet.ts`: `readCatalogSheet` (context RPC → фід/таблиця → рядки + закріплене), `runCatalogSheetEdit` (begin → читати → патч → писати з тим самим маркером → читати назад → settle), `handleCatalogSheet(read|save|status)`.
- [ ] T006 [US1] Маршрути `/catalogs/sheet`, `/catalogs/sheet/save`, `/catalogs/sheet/status` у `drive-ops/index.ts` з доступом до R2-сховища і Drive за credential каталогу.
- [ ] T007 [US1] Воркер: `deps.readSheetPins`, `applySheetPins` після `rebuildCatalogRows`, `deps.recordSheetAutos` після перевіреного запису (`worker.ts`, `index.ts`).
- [ ] T008 [US1] Фон: `service_due_catalog_sheet_edits` + `runCatalogSheetEdit` у тіку `catalog-updater` до claim раундів.
- [ ] T009 [P] [US1] Веб-клієнт `apps/web/src/api/catalog-sheet.ts`.
- [ ] T010 [P] [US1] `catalogSheetDraft.ts`: чернетка (зміни, повернення, прибрані), валідація, перелік змін для збереження, «≥1 у показі».
- [ ] T011 [US1] `CatalogSheetEditor.tsx` (+ css лише токени): таблиця з липким заголовком, редагування на місці, позначка закріплення з підказкою, «Прибрати/Повернути» на рядку, «Скасувати / Зберегти (N)», стани завантаження/помилки/зайнято. Тексти без «Google» у R2.
- [ ] T012 [US1] Пункт «Редагувати таблицю» в `UpdaterRowActions.tsx` + проводка в `CatalogUpdaterRow.tsx`/`CatalogUpdaterSideDialogs.tsx`; неактивний при `lockedReason`, від'єднаному Drive, публікації в роботі.
- [ ] T013 [P] [US1] Локалі `uk.ts`, `en.ts`.
- [ ] T014 [P] [US1] Аналітика `catalog_sheet_editor_opened/saved/load_failed` у `team/catalog-updater/analytics.ts` (і реєстр подій, якщо закритий).

## Phase 3: US4 — зайнято, конфлікт, обрив (P2)

- [ ] T015 [US4] Збереження при `CATALOG_BUSY`/`SOURCE_CHANGED` не губить чернетку; `accepted` → опитування статусу до `saved|failed` (≤ 2 хв), далі «Зберігаємо у фоні».

## Phase 4: Тести й перевірка

- [ ] T016 [P] `tests/catalog-sheet-pins.test.ts`: applySheetPins (колонки, autos, image-каталог, вихід за межі рядків ігнорується), патч фіду, групування Drive-оновлень.
- [ ] T017 [P] `tests/catalog-sheet-edit.test.ts`: runCatalogSheetEdit на фейковому сховищі (маркер той самий, лише названі клітинки, обрив → accepted, відмова → failed).
- [ ] T018 [P] `tests/catalog-sheet-editor.test.tsx`: меню → вікно, правка, валідація, позначка → повернення, прибрати/повернути, payload збереження, R2 без «Google».
- [ ] T019 Випадок у `tests/catalog-updater-worker.test.ts`: закріплене пережило раунд, autos повідомлено.
- [ ] T020 SQL-перевірка міграції на бета-БД (rollback-прогін: begin/settle/busy/revert/fence `task_cleanup_coverage_verified()`), потім накат + запис у `schema_migrations`.
- [ ] T021 Гейти: eslint/prettier змінених, `check-design-tokens`, `check-tailwind-classes`, `verify-styles`, tsc web + functions (deno check), single-worker vitest змінених + related.
- [ ] T022 Клік-тест на беті (quickstart 1–6, 8) на 1440×800, скріншоти у scratchpad.
- [ ] T023 Пуш гілки, повідомлення 0b: гілка, міграція, підсумок, порядок викладки.

## Аналіз (speckit-analyze, 2026-12-05)

- FR-001…FR-016 покриті T001–T019. FR-017 переформульовано: слід у журналі (T002), без запису в «Історії оновлень».
- SC-002/SC-003 перевіряють T022 і T019. SC-005 перевіряє T017 (обрив на кожному етапі).
- Конфліктів із b0/f4 у схемі немає (власні таблиці й RPC). Точка дотику в `worker.ts` — один крок після `rebuildCatalogRows`. Звірити перед пушем.
- Ризик R5 (публікація почалась між читанням і записом фіду) прийнято. Наступний раунд самовиправляє.
