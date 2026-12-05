# Contracts: 081

## Колонки редактора

| ключ | колонка | редагується |
|---|---|---|
| `id` | A | ні |
| `title` | B | так, 1–200 |
| `description` | C | так, 0–9999 |
| `availability` | D | лише через «Прибрати / Повернути» (`out of stock` ↔ автоматичне) |
| `price` | F | так, `^\d{1,9}(\.\d{1,2})? [A-Z]{3}$` |
| `link` | G | так, `https://`, ≤ 2000, без пробілів |
| `image_link` | H | так, `https://`, ≤ 2000; лише для читання в каталозі з картинками |

Типи — `packages/shared/src/team/catalog-sheet.ts` (лише типи й парсери, `--shared-server-only` для next:quick).

## drive-ops

### `POST /catalogs/sheet` — прочитати

Запит: `{ teamId, catalogId, expectedActorId }`

Відповідь:

```ts
{
  catalogId: string;
  backend: 'r2' | 'drive';
  kind: 'video' | 'image';
  revision: string;        // останнє збереження редактора, '' якщо не було
  busy: null | 'CATALOG_BUSY';
  rows: Array<{
    id: string; title: string; description: string; availability: string;
    price: string; link: string; imageLink: string;
  }>;
  pins: Array<{ row: number; column: SheetColumn; auto: string | null }>;
}
```

Помилки: `PERMISSION_DENIED`, `NOT_FOUND`, `STORAGE_UNAVAILABLE` (R2), `DRIVE_UNAVAILABLE`/`RATE_LIMITED` (Drive), `PROCESS_RESULT_UNCERTAIN` (вихід не схожий на каталог).

### `POST /catalogs/sheet/save` — зберегти

Запит:

```ts
{
  teamId, catalogId, expectedActorId,
  editId: string;          // uuid з вебу; повтор = те саме збереження
  revision: string;        // з читання
  productCount: number;    // rows.length з читання
  changes: Array<
    | { row: number; column: Editable; value: string }      // закріпити
    | { row: number; column: Editable | 'availability'; revert: true } // повернути автоматичне
    | { row: number; column: 'availability'; value: 'out of stock' }   // прибрати
  >;                       // 1..400 змін
  current: Array<{ row: number; column: string; value: string }>; // поточні значення змінених клітинок (стають auto для нових закріплень)
}
```

Відповідь: `{ editId, state: 'saved' | 'accepted' | 'failed', errorCode: string | null, revision: string }`.

- `saved` — записано й перевірено.
- `accepted` — прийнято, запис доводить фон (обрив, таймаут). Веб каже «Зберігаємо…» і питає статус.
- `failed` — нічого не змінено, `errorCode`: `CATALOG_BUSY`, `SOURCE_CHANGED` (інша ревізія), `INVALID_INPUT`, `PERMISSION_DENIED`, `NOT_FOUND`.

### `POST /catalogs/sheet/status` — `{ teamId, catalogId, expectedActorId, editId }` → як у save.

## RPC (service_role)

- `service_catalog_sheet_context(p_team uuid, p_catalog uuid, p_actor uuid) → jsonb`
- `service_begin_catalog_sheet_edit(p_team, p_catalog, p_actor, p_edit uuid, p_owner text, p_request jsonb) → jsonb` (план: `writes`, вихід, `productCount`)
- `service_settle_catalog_sheet_edit(p_edit uuid, p_owner text, p_outcome text, p_code text) → jsonb`
- `service_catalog_sheet_edit_status(p_team, p_catalog, p_actor, p_edit) → jsonb`
- `service_due_catalog_sheet_edits(p_owner text, p_limit int) → jsonb` (фон)
- `service_catalog_sheet_pins(p_catalog uuid) → jsonb` (воркер: `[{row, column, value}]`)
- `service_record_catalog_sheet_autos(p_catalog uuid, p_autos jsonb) → void`

## Воркер

`deps.readSheetPins?(catalogId)` перед записом, `applySheetPins(rows, pins, { kind })` після `rebuildCatalogRows`, `deps.recordSheetAutos?(catalogId, autos)` після перевіреного запису (best effort).

## Веб-аналітика

`catalog_sheet_editor_opened {backend, products, pinned}`, `catalog_sheet_editor_saved {changed, reverted, removed, restored, outcome, code}`, `catalog_sheet_editor_load_failed {code}`.
