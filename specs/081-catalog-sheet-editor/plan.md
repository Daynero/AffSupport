# Implementation Plan: Редактор таблиці каталогу

**Branch**: `081-catalog-sheet-editor` | **Date**: 2026-12-05 | **Spec**: [spec.md](spec.md)

## Summary

Вікно «Редагувати таблицю» в меню рядка каталогу. Воно читає поточний вихід каталогу: фід R2 або Google-таблицю. Людина змінює клітинки або знімає товари з показу (`out of stock`) і тисне «Зберегти». Тоді `drive-ops` за орендою каталогу пише лише названі клітинки й перевіряє їх читанням назад. Змінене закріплюється в `team_catalog_sheet_pins`. Кожне автооновлення застосовує закріплення одним кроком після `rebuildCatalogRows`. Обірване збереження доводить фон `catalog-updater`.

## Technical Context

**Language/Version**: TypeScript 5 (web React 19 + Vite; Supabase Edge Functions на Deno), PostgreSQL 17
**Primary Dependencies**: HeroUI v3 через `apps/web/src/components/ui`, токени `tokens.css`; `_shared/drive.ts` (Sheets), `_shared/catalog-feed.ts` (R2)
**Storage**: Postgres (нова таблиця й журнал), R2 (фід), Google Sheets
**Testing**: vitest single-worker (`--pool=forks --poolOptions.forks.singleFork=true`), SQL-перевірки на бета-БД у `begin … rollback` (міграція без власних `begin/commit`)
**Target Platform**: веб (Chrome/Safari/Edge), без змін агента
**Project Type**: web + backend функції; агент і нативні частини не змінюються
**Performance Goals**: відкриття ≤ 3 с (R2) / ≤ 6 с (Drive) для 400 товарів; збереження ≤ 5 с / ≤ 10 с
**Constraints**: одна квота читання Sheets на відкриття; запис без зміни маркерів; оренда 90 с
**Scale/Scope**: до 400 товарів (b0 знімає межу, row_index до 9999), до 400 змін за одне збереження

## Constitution Check

- **I. Типізовані контракти на межі**: запити й відповіді парсяться в `packages/shared/src/team/catalog-sheet.ts` і в RPC. ✅
- **III. Найменші права**: RPC лише для `service_role`, таблиці без політик для клієнтів, право `edit` перевіряє сервер. ✅
- **V. Помилки**: лише коди з `TEAM_ERROR_CODES`. Зайнятий каталог — наявний код, якщо підходить (`WRONG_STATE`/`CATALOG_PUBLICATION_PENDING`), інакше новий `CATALOG_BUSY` у закритому списку й у code map аналітики. ✅
- **VI. Фронтенд**: лише інвентар `components/ui`, токени, локалі uk/en. ✅
- Міграції лише додають (`check-migrations-additive`); cleanup fence для нових таблиць. ✅

## Project Structure

```
specs/081-catalog-sheet-editor/   spec, plan, research, data-model, contracts/, quickstart, tasks
supabase/migrations/20261227400000_catalog_sheet_editor.sql
supabase/functions/_shared/catalog-sheet.ts        колонки, applySheetPins, патч фіду, план Drive-запису
supabase/functions/_shared/drive.ts                 readNativeCatalogBlock; marker необов'язковий у writeNativeSpreadsheetCells
supabase/functions/drive-ops/catalog-sheet.ts       read / save / status + runCatalogSheetEdit
supabase/functions/drive-ops/index.ts               маршрути /catalogs/sheet*
supabase/functions/catalog-updater/worker.ts        readSheetPins → applySheetPins → recordSheetAutos
supabase/functions/catalog-updater/index.ts         deps + фоновий прохід service_due_catalog_sheet_edits
packages/shared/src/team/catalog-sheet.ts           типи, парсери, правила значень
apps/web/src/api/catalog-sheet.ts                   клієнт
apps/web/src/team/catalog-updater/CatalogSheetEditor.tsx       вікно
apps/web/src/team/catalog-updater/catalogSheetDraft.ts         чисті правила чернетки
apps/web/src/team/catalog-updater/UpdaterRowActions.tsx        пункт меню
apps/web/src/team/catalog-updater/CatalogUpdaterRow.tsx / CatalogUpdaterSideDialogs.tsx  проводка
apps/web/src/locales/{uk,en}.ts
apps/web/src/team/catalog-updater/analytics.ts
tests/catalog-sheet-pins.test.ts, tests/catalog-sheet-edit.test.ts, tests/catalog-sheet-editor.test.tsx
```

**Structure Decision**: доступ до Drive і R2 у `drive-ops` уже є (перейменування каталогу). Спільна логіка патчу лежить у `_shared`, бо її використовує і фон у `catalog-updater`.

## Порядок викладки (для 0b)

1. Міграція `20261227400000`.
2. Функції `drive-ops` і `catalog-updater`. Воркер без міграції не ламається: `readSheetPins` при помилці RPC повертає порожньо.
3. Веб.
4. `packages/shared`: лише типи → `--shared-server-only`.

## Complexity Tracking

| Що | Чому потрібно | Простіше відхилено, бо |
|---|---|---|
| Журнал `catalog_sheet_edits` з орендою | FR-013: обрив не лишає розбіжності | Без журналу закріплене могло б застрягти напівзаписаним |
| «Прибрати» = `out of stock` | рядок не ламає публікацію й ріст | Структурне вирізання ламає рецепти (research R2) |
