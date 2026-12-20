# Plan: 088 — замінити вставки

Спайк довів метод: `fleur/reinsert/SPIKE.md`. Скрипти спайку — взірець алгоритмів, їх треба перенести
в TypeScript без зміни чисел: `/Volumes/LaCie/DevData/Soty/fleur/reinsert/spike/`
(`analyze.mjs` — склейки й сегменти, `label.mjs` — питання до моделі, `refine.mjs` — покадрове
уточнення, `persist.mjs` — смуга субтитрів, `transplant.mjs` — кольори, профіль тіні, маска,
перенесення). Очікувані результати на роликах спайку — `spike/out/*.slots.json`.

## Головне рішення

«Замінити вставки» — це **той самий інструмент вставок в іншому режимі**, а не новий редактор.
Готове відео стає головним відео монтажу. Місця старих вставок стають місцями монтажу — не з ритму, а
зі знайдених кадрів. Усе інше вже є: теки, підбір кліпів, «Скласти» під слова, варіації, таймлайн,
перегляд, експорт на комп'ютері. Нове — три речі: пошук вставок, шар перенесених субтитрів, режим.

У Студії це другий інструмент: `id: 'reinsert'`, свій рядок у «Новий монтаж», той самий компонент
сторінки з режимом. Дані проєкту — `InsertsProjectData` з необов'язковим полем `found`.

## Шари

```text
packages/shared/src/reinsert/        чисті функції, без Node і без DOM
  types.ts        FoundInserts, BurnedCaptions, ReinsertGrid, розбір і перевірка
  cuts.ts         різниця кадрів 64×64, склейки, сегменти, ключові кадри
  refine.ts       мітки моделі + кадри → місця (кадри сітки)
  band.ts         карта сталості на склейках → смуга субтитрів
  style.ts        кольори тексту, профіль тіні → BurnedCaptions
  transplant.ts   маска тексту кадру, шар RGBA смуги, оцінка «сумнівно»
packages/shared/src/reinsert-ask.ts  питання до моделі, схема, розбір відповіді, ціна
apps/agent/src/reinsert/             пошук: завантажити, прочитати кадри, спитати, уточнити
apps/agent/src/inserts/              рендер: шар субтитрів, точна сітка, звук копією
supabase/functions/reinsert-find/    платний крок із картинками
apps/web/src/inserts/                режим: панель, пошук, фіксовані місця, експорт
apps/web/src/studio/preview/         шар перенесених субтитрів у перегляді
```

## Контракти

### Типи (`packages/shared/src/reinsert/types.ts`)

```ts
/** Кадри готового відео з його точною частотою: кадр n стоїть від n / fps секунд. */
export interface ReinsertGrid { fps: number; frames: number; width: number; height: number }

/** Місце старої вставки, у кадрах сітки; `end` не входить. */
export interface FoundSlot { start: number; end: number }

/** Вшиті субтитри ролика: де вони і з чого зроблені. Вивчено з самого ролика. */
export interface BurnedCaptions {
  /** Рядки повного кадру, де живуть субтитри, з полем на тінь: [top, bottom). */
  top: number;
  bottom: number;
  /** Рядки самого тексту всередині смуги: top ≤ lineTop < lineBottom ≤ bottom. */
  lineTop: number;
  lineBottom: number;
  /** `over` — літери поверх картинки; `bar` — окрема планка поза картинкою, лишається цілою. */
  kind: 'over' | 'bar';
  /** Кольори заливки тексту й плашок, до 4. */
  inks: [number, number, number][];
  /** Кольори рамки під активним словом («караоке»), до 4; буває порожнім. */
  boxes: [number, number, number][];
  /** Прозорість тіні за відстанню від заливки, від 1 px; 0..1; до 14 значень. */
  shadow: number[];
  /** Темніше за це навколо літери — це її обвідка. */
  ringLuma: number;
}

export interface FoundInserts {
  version: 1;
  grid: ReinsertGrid;
  slots: FoundSlot[];
  /** null — вшитих субтитрів не знайдено. */
  captions: BurnedCaptions | null;
  /** Номери місць у `slots`, де субтитри можуть перенестись не цілком. */
  doubtful: number[];
}

/** Мілісекунда, з якої рендер стає рівно на кадр: униз. */
export const frameMs = (grid: Pick<ReinsertGrid, 'fps'>, frame: number) =>
  Math.floor((frame * 1000) / grid.fps);
```

`parseFoundInserts(value): FoundInserts | null` — кожне поле обмежене (слотів ≤ 2000, кадрів ≤ 6 год,
кольорів ≤ 4, тінь ≤ 14 значень).

### Перенесення (`transplant.ts`)

```ts
/**
 * Шар субтитрів однієї смуги: RGBA шириною `width`, висотою `bottom - top`.
 * Заливка тексту й плашок — непрозорі пікселі зі `band`; навколо — чорний із прозорістю тіні;
 * решта прозора. Для `bar` — уся смуга непрозора. `band` — RGB або RGBA рядки [top, bottom) кадру.
 */
export function captionLayer(
  band: Uint8Array | Uint8ClampedArray, channels: 3 | 4, width: number,
  captions: BurnedCaptions, out: Uint8ClampedArray
): { kept: number; dropped: number; unsure: number };
```

`unsure` — шматки тексту, схожі на літеру, але не прийняті. Місце сумнівне, коли за його кадри
`unsure / (kept + unsure) > 0.15` або стиль не вивчено (`doubtfulSlots`).

Одна функція для сторінки й програми. Жодних алокацій на кадр, які можна винести (буфери — у
`createCaptionLayerer(width, captions)`).

### Програма: пошук (`apps/agent/src/reinsert/`)

- `POST /api/reinsert/scan` тіло `{ contentKey, transferUrl, grant }` (як `/api/inserts/analyze`) →
  `{ id }`. Та сама `contentKey` відповідає з кешу.
- `GET /api/reinsert/scan/:id` →
  - `{ state: 'running', stage: 'downloading' | 'looking' | 'measuring', progress }`
  - `{ state: 'asking', grid, durationMs, frames: [{ n, jpeg }] }` — `n` номер сегмента, `jpeg` —
    base64, 256×256, ≤ 120 кадрів
  - `{ state: 'done', found: FoundInserts }`
  - `{ state: 'failed', errorCode }`
- `POST /api/reinsert/scan/:id/labels` тіло `{ labels: [{ n, kind: 'main' | 'insert' | 'card' }] }` →
  далі `measuring` → `done`.
- `POST /api/reinsert/scan/:id/cancel`.
- Контракт: `AGENT_TOOL_CONTRACTS.reinsert = 1`. Сторінка зі старішою програмою просить оновити її,
  «Авто-вставки» працюють, як працювали.

Сітка: частота з `probeMedia` без округлення; кадри читаються через `fps=<частота>` — так само, як
їх читає рендер.

### Програма: рендер (`toolId: 'inserts'`)

`InsertsRunOptions.reinsert?: { fps: number; captions: BurnedCaptions | null }`. Коли поле є:

1. Сітка рендеру — `reinsert.fps` (а не округлена частота). Відхиляється, якщо різниться від
   виміряної більш як на 1 %.
2. Кліпи без звуку, що б не казали гучності. Кліп, коротший за місце, стоїть останнім кадром.
3. Звук головного відео копіюється (`-c:a copy`), коли гучність 1 і музики немає.
4. Якість: CRF 18 (VideoToolbox — відповідник).
5. Шар субтитрів: другий процес FFmpeg читає смугу `[top, bottom)` головного відео на тій самій
   сітці, Node рахує `captionLayer` для кадрів, що стоять під кліпами, і пише RGBA у stdin процесу,
   що кодує; той кладе шар поверх на `y = top`. Поза кліпами шар прозорий. Проміжних файлів немає.
   Повтор кодування (VideoToolbox → libx264) перезапускає й читача. Скасування зупиняє обидва.

### Сервер (`supabase/functions/reinsert-find/`)

Тіло `{ durationMs, frames: [{ n, jpeg }] }` (≤ 120 кадрів, кожен ≤ 48 КБ base64, `maxBodyBytes`
6 МБ; `jobKey`, `expectedPrice`, `priceVersion` додає платний крок) → `{ labels: [{ n, kind }], presenter }`. Модель `claude-haiku-5-5`, зусилля `medium`,
відповідь за схемою. Кожен надісланий `n` має мітку — інакше відповідь не приймається. Ціна:
`reinsertFindPrice(durationMs) = 1 + max(1, ceil(хвилин))`. Функція — `reinsert_find` у
`private.ai_features`, `AI_CREDIT_FEATURES`, `credits/features.ts`.

`ClaudeRequest` дістає `images?: { mediaType: 'image/jpeg'; data: string; label?: string }[]`: у
`content` перед кожною картинкою йде її `label` («Frame N»), після всіх — текст. Саме цей порядок
міряв спайк (345 з 345).

### Сторінка

- Інструмент `reinsert` у `studio/tools.ts`; `InsertsPage` з режимом; `PROJECT_TOOL` за режимом.
- `InsertsProjectData.found?: { videoId: string; contentId: string | null; found: FoundInserts } | null`.
- Місця: `fixedPlaces(found, longestClipMs)` замість `insertsByRhythm`. Місце, довше за найдовший
  кліп, ділиться на рівні шматки. Після правок людини місця — це кліпи, що стоять.
- Заповнення без моделі — одразу, коли є місця й теки (безкоштовно, з «скасувати»).
- «Скласти» під слова — той самий платний крок `inserts-plan`, місця фіксовані.
- Перегляд: `PreviewSource.burned?: BurnedCaptions`. Плеєр малює шар у canvas над кліпом із кадру
  головного відео (`requestVideoFrameCallback`), тією ж `captionLayer`.
- Експорт: `reinsert` у параметрах запуску; субтитри Студії вимкнені (`captions: 'none'`).
- Сумнівне місце: стан на кліпі таймлайна (токен попередження), без тексту.

## Хвилі

1. **Студія**: shared + програма (пошук, рендер) + сервер + сторінка (сценарій 1). Бета, проклік.
2. **Під слова й Провідник**: фіксовані місця в «Скласти», варіації; дія над відео (сценарії 2, 3).
3. **Каталоги**: нова версія, «до/після», рішення, черга (сценарій 4).
4. **Поліш**: рамка активного слова, тонке письмо, знімок розкладу у відео, зробленому в Студії.

## Міграції

Номери вищі за `20270119800000`. На беті — psql + рядок у `schema_migrations`. Перша:
`20270120100000_ai_feature_reinsert_find.sql` (+ `ROLLBACK.md`).

## Перевірка

- Поруч із правкою: `tsc`, `eslint`, стильові сторожі, тести `tests/{reinsert,studio,montage,inserts}*`
  — лише через `/Volumes/LaCie/DevData/Soty/perf-team/heavy.sh`, load ≤ 8, vitest single-fork.
  `npm run verify` на цій машині не запускати.
- Еталон: місця на роликах спайку збігаються з `spike/out/*.slots.json`.
- Бета, Chrome 1440×800: сценарії від нуля до файлу; кадри файлу на межах звірені очима.
