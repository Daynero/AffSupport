# Tasks: 088 — замінити вставки

**Input**: [spec.md](spec.md), [plan.md](plan.md). Тести — разом із кожною задачею (vitest single-fork
через `perf-team/heavy.sh`).

## Хвиля 1 — Студія (US1)

### A. Ядро (shared)

- [x] T001 `packages/shared/src/reinsert/types.ts`: типи з плану, `parseFoundInserts`, `frameMs` + тести.
- [x] T002 `reinsert/cuts.ts`: різниця кадрів, склейки, сегменти, хвіст, ключові кадри (з
      `analyze.mjs`) + тести на синтетичних кадрах.
- [x] T003 `reinsert/refine.ts`: мітки + кадри → місця (з `refine.mjs`: еталон, пороги, самонавчання,
      наплив ≤ 0,6 с, не через жорстку склейку, < 0,3 с не чіпати) + тести.
- [x] T004 `reinsert/band.ts`, `style.ts`: смуга, кольори, профіль тіні, планка (з `persist.mjs`,
      `transplant.mjs`) + тести.
- [x] T005 `reinsert/transplant.ts`: `captionLayer`, `createCaptionLayerer`, оцінка сумнівності + тести.
- [x] T006 Звірка з еталоном: скрипт `scripts/reinsert-check.mjs <відео> [мітки.json]` друкує місця;
      на роликах спайку збіг із `spike/out/*.slots.json`.

### B. Сервер

- [x] T010 `_shared/claude.ts`, `claude-sdk.ts`: `images` у запиті + тест.
- [x] T011 `packages/shared/src/reinsert-ask.ts`: питання, схема, розбір, `reinsertFindPrice` + тести.
- [x] T012 `supabase/functions/reinsert-find/{index,handler}.ts`, `config.toml` + тести обробника.
- [x] T013 Міграція `20270120100000_ai_feature_reinsert_find.sql`, `ROLLBACK.md`, `AI_CREDIT_FEATURES`,
      `credits/features.ts`.

### C. Програма

- [x] T020 `apps/agent/src/reinsert/scan.ts`, `routes.ts`: робота пошуку, кеш, скасування; контракт
      `reinsert: 1` + тести.
- [x] T021 `inserts-run.ts`: `reinsert` у параметрах запуску (розбір, межі) + тести.
- [x] T022 `inserts/render-args.ts`, `render.ts`, `delegate.ts`: точна сітка, тихі кліпи, останній
      кадр, звук копією, CRF 18, шар субтитрів через stdin + тести аргументів і живий прогін.

### D. Сторінка

- [x] T030 Інструмент `reinsert` у `studio/tools.ts`, режим у `InsertsPage`/`project.ts` (`found`,
      розбір старих проєктів, злиття, копія, картка).
- [x] T031 `useFinding.ts`: програма → платний крок → програма; стан, скасування, помилки, аналітика.
- [x] T032 Фіксовані місця: `fixedPlaces` у shared, `plan.ts`, `usePlan.ts`, `useFreeChanges.ts`;
      заповнення без моделі.
- [x] T033 Панель режиму (`RecipePanel`): відео, «Знайти вставки», теки, варіації; без ритму, хука,
      музики, субтитрів.
- [x] T034 Перегляд: `PreviewSource.burned`, шар у `preview/player.ts` (canvas, кадр головного відео).
- [x] T035 Експорт: `reinsert` у запуску, субтитри Студії вимкнені.
- [x] T036 Сумнівне місце: стан на кліпі таймлайна.
- [x] T037 Локалі, `/design`, стильові сторожі.

### E. Бета

- [x] T040 Міграція на беті (psql + `schema_migrations`), функція, збірка shared, програма.
- [x] T041 Проклік сценарію 1 у Chrome 1440×800; кадри файлу на межах; скріни в `~/Downloads`.

## Хвиля 2 — під слова й Провідник (US2, US3)

- [ ] T050 «Скласти» з фіксованими місцями; варіації.
- [ ] T051 Дія «Замінити вставки» над відео (`MATERIAL_ACTION_IDS`, `MaterialActionHost`), перехід у
      Студію з обраним відео.
- [ ] T052 Бета, проклік сценаріїв 2 і 3.

## Хвиля 3 — Каталоги (US4)

- [ ] T060 Нова версія відео каталогу як запуск `inserts` з `reinsert`; зберігання «кандидата».
- [ ] T061 Вікно «до/після», рішення «замінити / відмовитись / переробити», черга.
- [ ] T062 Заміна версії на місці: відео каталогу бере вміст кандидата, старий вміст іде в кошик
  (`20270120200000_catalog_reinsert_candidates.sql`, маршрути `space-storage/catalog-reinsert`); смуги
  `round` і `publication`, блокери. Не `service_catalog_r2_slot_swap`: той бере лише перезшивки раунду.
- [ ] T063 Бета, проклік сценарію 4.

## Хвиля 4 — поліш

- [x] T070 Рамка активного слова («караоке»), тонке письмо.
- [ ] T071 Знімок розкладу у відео, зробленому в Студії: межі без моделі.
- [ ] T072 Фінальний проклік трьох сценаріїв, GIF.
