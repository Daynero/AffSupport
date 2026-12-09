# Implementation Plan: Соц → БМ → РК — ієрархія й карта бульбашок

**Feature**: `083-social-bm-rk-map` | **Date**: 2026-12-09 | **Spec**: [spec.md](spec.md)

**Branch**: план — `feat/083-plan`; пісочниця — `feat/083-sandbox`. Інтеграцію в продукт починати **після релізу 1.8.2** від тодішньої голови `future/after-1.8`. `.specify/feature.json` не змінюємо.

**Input**: спека 083, погоджений прототип `prototype/index.html`, пісочниця `sandbox/` (етап 1), таблиця акаунтів 038 у коді.

## Summary

Додати рівень БМ між соцом і РК, ручні стани (позначка РК, «на селфі» соца), сітку доступів соців до БМ, необов'язкову покупку й режим аналітики. Показати це новим виглядом «Карта» поруч із таблицею 038.

Підхід:
- Соц і РК лишаються наявними таблицями 017/038. Нове — БМ, доступ «багато до багатьох», журнали, покупки й довідники.
- Усі мутації — у конверті 038 (квитанції, CAS, реальний час через сигнал простору).
- «Зробити основним» лише синхронізує похідний соц РК, без переносу 038.
- Карта — canvas-модуль `map.js` із пісочниці в острові React. Дані — той самий `useAccounts`, що й у таблиці.
- Формули аналітики — чиста функція в shared, факти — один RPC.

Рішення й відкинуті варіанти — [research.md](research.md) R1–R20.

## Technical Context

**Language/Version**: TypeScript 5.9 strict, React 19, PostgreSQL 17 (Supabase), Node 22.12–24.

**Primary Dependencies**: наявні HeroUI v3 / React Aria, токен-шар і Tailwind v4, Supabase JS. Карта — `<canvas>` 2D без бібліотек. **Нових залежностей нема.**

**Storage**: наявні `team_accounts`, `team_account_agents`, запуски, фінанси 027, порядок і архів 038. Нові таблиці: `team_account_bms`, `team_account_bm_access`, `team_account_agent_mark_events`, `team_account_structure_events`, `team_account_shops`, `team_account_purchase_types`, `team_account_purchases`, `team_account_purchase_items`. Див. [data-model.md](data-model.md).

**Testing**: Vitest одним воркером (`--pool=forks --poolOptions.forks.singleFork=true`), SQL-тести `supabase/tests/database/`, браузерна перевірка карти наявним Playwright-драйвером, фікстури аналітики з пісочниці. Загальна перевірка — `npm run verify` (на цій машині лише під замком `heavy.sh` і при load ≤ 8).

**Target Platform**: веб Soty на десктопі й дотику (Mac M-серії, Windows, телефон 390 px). Агент Soty не змінюється.

**Project Type**: монорепо — `apps/web`, `packages/shared`, `supabase/`.

**Performance Goals**:
- SC-005: 200 РК в одному соці — без помітних підвисань на MacBook Air M1; кадр p95 ≤ 16 мс, жоден > 50 мс.
- Пісочниця (етап 1): 300 РК без лагів — та сама планка.
- SC-003: перенос РК зберігається ≤ 1 с.

**Constraints**: не погіршити фізику прототипу (м'які оболонки, «бульк», поглинання, захоплення 260 мс, мишею — одразу після 4 px); кольори лише з токенів (FR-011); стан ніколи лише кольором (US2-2); «Зменшити рух» гасить анімацію; приватність аналітики (без назв, ID, сум).

**Scale/Scope**: 7 історій, 30 FR, 9 SC. До 50 соців, 500 РК, ~100 БМ на простір (межа 038).

## Constitution Check

*Перевірено до research і після дизайну: **PASS**, винятків не потрібно.*

| Принцип | Як дотримано |
|---|---|
| I — Типізовані межі | Парсери й закриті списки в `packages/shared/src/team/account-structure.ts`; невідоме поле ігнорується, невідомий код → `UNKNOWN`; тести меж |
| II — Одне джерело релізу | Версії, теги й маніфести не змінюються |
| III — Найменші права | RLS увімкнено й примусово на всіх нових таблицях, `revoke all`; читання лише через RPC; ціни за гейтом фінансів (R15); `security definer` з порожнім `search_path`; SQL-тести на не учасника й `view` |
| IV — Дочірні процеси | Не зачіпає |
| V — Стабільні результати | Конверт 038: `request_id`, квитанції, CAS, закриті коди, «невідомий результат» → `get_team_account_mutation` |
| VI — UI і стан | Компоненти з `apps/web/src/components/ui/`, токени, один власник реального часу (`useTeamRealtime`), без опитування, i18n `uk`/`en`, фокус і клавіатура |
| Аналітика | Нові значення в наявних подіях 038 → SQL-гард → CLI `scripts/analytics/accounts.ts`; [contracts/analytics-events.md](contracts/analytics-events.md) |

## Project Structure

### Documentation

```text
specs/083-social-bm-rk-map/
├── OVERVIEW.md             # коротко для власника
├── spec.md                 # уточнено 09.12 (FR-001, FR-003, FR-023/024, Key Entities)
├── plan.md                 # цей файл
├── research.md             # R1–R20
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── db-schema.md        # ескіз DDL міграцій A–D, SQL-тести
│   ├── rpc.md              # читання й мутації
│   ├── analytics-events.md
│   ├── sandbox-mapping.md  # store.js → продукт
│   └── ui-mapping.md       # екрани пісочниці → інвентар і токени
├── tasks.md
├── prototype/index.html    # погоджений орієнтир
└── sandbox/                # етап 1, команда 083
```

### Source Code

```text
supabase/migrations/
  <ts>_account_bm_structure.sql        # A: БМ, доступ, колонки, журнали, розширення 038
  <ts>_account_purchases.sql           # B: покупки й довідники
  <ts>_account_bm_functions.sql        # C: RPC 083
  <ts>_account_bm_lifecycle.sql        # D: заміни функцій 038 у місці
supabase/tests/database/account-bm-*.test.sql, account-purchases.test.sql

packages/shared/src/team/
  account-structure.ts      # нове: типи, парсери, стан РК, резерв, «доступ через»
  account-insights.ts       # нове: формули A1–A8
  account-purchases.ts      # нове: типи й парсери покупок, частка партії
  accounts.ts, account-overview.ts, analytics.ts   # розширення

apps/web/src/api/team.ts    # обгортки нових RPC
apps/web/src/team/accounts/
  AccountSpace.tsx          # перемикач «Таблиця / Карта»
  AccountGroup.tsx          # групи БМ у таблиці
  BmGroup.tsx               # нове: заголовок БМ зі зведенням і ключем
  AgentRow.tsx, agentActions.tsx       # позначка, «Перемістити до БМ…»
  map/                      # нове
    AccountMap.tsx          # острів React: canvas + доступне дерево + шлях «Соц › БМ»
    map.js                  # порт із sandbox/map.js (фізика, малювання, жести)
    mapTheme.ts             # читання токенів у кольори canvas
    MapLegend.tsx, MapInsightPanel.tsx
  panels/                   # нове: панелі соца, БМ, РК (US2-3, US5-3/5)
    SocialPanel.tsx, BmPanel.tsx, AgentPanel.tsx
    BmAccessSection.tsx, PurchaseCard.tsx, StructureHistory.tsx
  dialogs/                  # нове
    BmDropDialog.tsx        # «Додати резервний доступ / Перенести»
    MarkAgentDialog.tsx
  AccountArchiveDrawer.tsx  # розширення: БМ, що переїдуть
  useAccounts.ts            # БМ і доступи в тому самому знімку
  useAccountPurchases.ts    # нове
  analytics.ts              # нові дії
apps/web/src/styles/tokens.css        # лише аліаси карти
apps/web/src/locales/uk.ts, en.ts
scripts/analytics/accounts.ts
tests/account-structure.test.ts, account-insights.test.ts, account-map-*.test.tsx,
      account-analytics-privacy.test.ts
```

**Structure Decision**: карта — частина наявного `AccountSpace`, а не окремий застосунок (як вирішено в 038). Фізика живе в одному модулі без React, щоб її можна було тестувати й переносити з пісочниці побайтно. Нові панелі спільні для таблиці й карти (FR-009).

## Фази доставки

0. **Пісочниця (етап 1, зараз).** Команда 083 будує `sandbox/` на моделі з [contracts/sandbox-mapping.md](contracts/sandbox-mapping.md). Вона — жива специфікація вигляду, жестів і формул. Інтеграцію не починаємо до релізу 1.8.2.
1. **Фундамент.** Міграції A і B, типи й парсери shared, розширення `get_team_accounts_overview`, SQL-тести інваріантів I-1/I-2, прав і SC-001. Нічого не видно користувачу.
2. **US1 — БМ у таблиці (P1, MVP).** Створення, зміна, видалення, порядок БМ; «Перемістити до БМ…»; групи БМ у таблиці 038. Без карти вже корисно.
3. **US3 — стан РК (P1).** Позначка з причиною, журнал, розбіжність, зведення на БМ. Таблиця — одразу; карта — у фазі 4.
4. **US2 — карта (P1).** Порт `map.js`, перемикач, панелі, шлях, легенда, фільтри, клавіатура й читач екрана, телефон. Перевірка SC-002 і SC-005 у браузері.
5. **US4 — перетягування (P2).** Перенос РК між БМ і в соц, перенос між соцами через 038, перетягування БМ на соц, архів соца з переліком.
6. **US5 — резерв і селфі (P2).** Доступи, двійники й нитки, «Зробити основним», селфі, «доступ через …», перемикач «Резервні доступи», переїзд при архіві.
7. **US6 — покупка (P3).** Картка, довідники, партія, гейт ціни, точка входу для сканера 084.
8. **US7 — аналітика (P3).** RPC фактів, формули A1–A8 з фікстурою пісочниці, режим карти, зведення.
9. **Інтеграція.** Аналітика й CLI, приватність, доступність, продуктивність, `npm run verify`, бета-клік-тест на 1440×800 і 390×844.

US1 — MVP після фундаменту. US3 не залежить від US2. US4 і US5 потребують карти. US6 можна робити паралельно з US4/US5 (інші файли), US7 — після US6. Міграції, `useAccounts` і `team.ts` спільні, їх зміни йдуть послідовно.

## Матриця вимог: FR → пісочниця → задачі

Де кожну вимогу вже можна побачити й перевірити в пісочниці і які задачі переносять її в продукт. Модулі пісочниці: `store.js` (дані й дії, bm-core), `map.js` (карта, bm-core), `analytics.js` (A1–A8, bm-plan), `ui.js` і `ui/*.js` (екрани, bm-ui). Як екрани стають компонентами інвентаря — [contracts/ui-mapping.md](contracts/ui-mapping.md). Перевірка — частина [SCENARIOS.md](sandbox/SCENARIOS.md) і автоматичні тести `sandbox/*.test.html`.

| FR | Де в пісочниці | Перевірка | Задачі |
|---|---|---|---|
| FR-001 | `store.js`: `shareBm`, `unshareBm`, `setBmHome`, `sel.validate` (I-1, I-2) | ч. 5; `invariants.test.html` | T005, T007, T009, T010, T011, T012, T054 |
| FR-002 | `store.js`: `createRk`/`moveRk` з `bmId: null`; `ui/table.js` — рядки під соцом над БМ | ч. 3, 8 | T005, T008, T012, T013, T016, T020 |
| FR-003 | `store.js`: `createBm`, `updateBm`, `setBmHome`; `ui/forms.js` `bmForm`; `ui/panel.js` «Зробити основним» | ч. 2, 5 | T005, T017, T022, T054, T055, T060 |
| FR-004 | `store.js`: `createBm`, `updateBm`, `deleteBm`, `reorderBms`; `ui/forms.js`, `ui/table.js` | ч. 2 | T015, T017, T018, T019, T020, T022, T079 |
| FR-005 | `store.js`: запуски, фінанси, позначки прив'язані до `rkId`; перевірка «показ не чіпає фінанси» | ч. 4, 5; `invariants.test.html` | T005, T015, T053 |
| FR-006 | `ui.js`: перемикач «Таблиця / Карта», вибір у localStorage | ч. 0, 7 | T038 |
| FR-007 | `map.js`: вкладені бульбашки, рух і масштаб без автонаближення | ч. 7 | T035, T037, T088, T090 |
| FR-007а | `map.js`: LOD L0–L3 за радіусом на екрані | ч. 7 | T091 |
| FR-007б | короткий ID — 3 цифри (`sel.rkShort`, `sel.bmShort`) | ч. 7 | T092 |
| FR-008 | `ui.js`: спільні пошук, фільтри, період | ч. 7, 8 | T030, T038 |
| FR-009 | `ui/panel.js`: одна панель для бульбашки й рядка | ч. 3, 7, 8 | T029, T040, T085, T086 |
| FR-010 | `map.js` + `ui.js`: клавіатура, дерево для читача екрана | ч. 12 | T032, T037, T045, T081, T089 |
| FR-011 | `tokens.css`, `styles.css`: кольори лише з ролей | ч. 12 | T014, T033, T036, T087 |
| FR-012 | `store.js`: `setRkMark`, `sel.stateOf` (пріоритет станів) | ч. 3 | T009, T010, T025, T026, T027, T028, T039, T087 |
| FR-013 | `ui/panel.js`, `ui/table.js`: «вимкнений, але має запуск» | ч. 3 | T028 |
| FR-014 | `store.js`: `markEvents` з автором і часом; `ui/panel.js` — історія | ч. 3 | T026, T029 |
| FR-015 | `map.js`, `ui/table.js`: зведення станів на БМ | ч. 2, 7 | T028 |
| FR-016 | `map.js` перетягування; `ui/actions.js` `moveRk` (меню, клавіатура) | ч. 4 | T021, T043, T044, T045 |
| FR-017 | `ui/actions.js` `moveRk`: підтвердження для іншого соца | ч. 4 | T044 |
| FR-018 | `store.js`: `structureEvents` (`rk_moved`) | ч. 4, 10 | T026, T049, T051 |
| FR-019 | `map.js`: режими «Стан» / «Аналітика», однаковий розмір у «Стан» | ч. 7, 9 | T072 |
| FR-019а | `map.js`: карта на все вікно, масштаб під екран; `loadDemo('big')` | ч. 7, 11 | T034, T037, T041 |
| FR-020 | `store.js`: `shareBm`; `map.js` двійники й нитки; `ui/panel.js` «Доступ до БМ» | ч. 5 | T054, T055, T056 |
| FR-020а | `store.js`: `setSocialState`; `ui/panel.js` «Вилетів на селфі», «доступ через …» | ч. 1, 5 | T057 |
| FR-020б | `ui/panel.js`, `ui/table.js`: «без резервного доступу»; `ui.js` перемикач «Резервні доступи» | ч. 5, 8 | T058, T059 |
| FR-021 | `store.js`: `moveBmFull`; `ui/actions.js` `bmToSocial` | ч. 4, 5 | T046, T047 |
| FR-022 | `store.js`: `archiveSocial`, `sel.archivePlan`; `ui/actions.js` `archiveSocial` | ч. 1, 5 | T048, T049, T050 |
| FR-023 | `store.js`: `setPurchase`, `createBatch`, `addToBatch`; `ui/forms.js` картка покупки | ч. 6 | T006, T062, T063, T064, T065, T067 |
| FR-024 | `store.js`: магазини, типи, `sel.purchaseShare`; `ui/forms.js` довідник | ч. 6 | T006, T062, T063, T066 |
| FR-023а | `store.js` `purchase.sellerNote`, `sel.sellerNoteOf` (v1.7; відкритий текст, лише вигадані дані) | — | T093, T094, T096, T097, T098 |
| FR-023б | — (лише продукт: гейт, шифрування, журнал) | — | T093, T094, T095, T098, T099 |
| FR-025 | `analytics.js` `analyze`, `metricFor`; `ui/analytics.js`; `map.js` режим «Аналітика» | ч. 9; `analytics.test.html` | T069, T070, T072, T073, T074 |
| FR-026 | `analytics.js` `factsFromState`: життя, спенд, «приблизно», очищений баланс = невідомо (v1.11, R24) | ч. 9; `analytics.test.html` | T070, T071 |
| FR-027 | `analytics.js` `excluded`, `excludedNote`; `ui/analytics.js` | ч. 9; `analytics.test.html` | T070, T073 |
| FR-028–FR-030 (US8) | — (наступна фаза) | — | T100–T104 |

Стан на 09.12: `store.js` і `analytics.js` злиті в `feat/083-sandbox`; `map.js` і `ui/*.js` у роботі. Задачі без FR (T001–T004, T023, T024, T031, T042, T052, T061, T068, T075–T078, T080, T082–T084) — підготовка, тексти, аналітика подій, приватність і перевірка.

## Межі даних і взаємодії

- **Один знімок.** Таблиця й карта читають той самий `useAccounts` (overview 038 + БМ). Фільтри, пошук і період спільні (FR-008). Вибір вигляду зберігається для учасника в наявних налаштуваннях простору (як згортання 038).
- **Показ ≠ перенос.** `set_team_account_bm_display` міняє соц показу й похідний соц РК однією транзакцією з одним записом історії. Перенос 038 із підтвердженням — лише «Перенести» і перенос РК між соцами (R4).
- **Ефективність.** Доступ архівного соца неефективний; на селфі — ефективний, але не робочий. Це обчислює shared, а не сервер.
- **Порядок.** Області `'bms'` і `'bm_agents'` поруч із 038. Перенос між контейнерами — в кінець цілі.
- **Перетягування на карті.** Стан машини як у 038: `idle → holding → dragging → pending → confirmed | failed | unknown`. Сигнал реального часу скасовує перетягування лише при зміні членства зачепленої області. Невдача — бульбашка повертається з «бульком» назад і тостом із повтором (US4-5).
- **Доступність карти.** Canvas — `aria-hidden`. Поруч — дерево `role="tree"` з тими самими вузлами в порядку `sort_rank`; фокус у дереві малює кільце на canvas. Стрілки, Enter, Escape (US2-8).
- **Тема.** `mapTheme.ts` читає токени при монтуванні й при зміні теми. Нових значень у коді нема.
- **Ціни.** Сервер не віддає ціни без гейту фінансів; клієнт ховає режим «Аналітика» за прапорцем `priceVisible` (R15).

## Міграція й сумісність

- Міграції — лише додавання. Наявні РК лишаються прямо в соці, порядок не змінюється (FR-002, SC-001).
- Старі клієнти (≤ 1.8.x) продовжують працювати: overview має лише нові поля; старі RPC 038 зберігають сигнатури; `add_team_account_agent` без `p_bm_id` кладе РК прямо в соц. Перенос РК між соцами старим клієнтом знімає `bm_id`, тож I-2 не порушується.
- Кожна нова `team_*` таблиця має тригер `task_cleanup_reference_fence` (R14). Після міграції — `select private.task_cleanup_coverage_verified()` = true і тести `acceptance-clock-deadlines`, `catalog-video-restitch-alias`, `restitch-selection-storage-sql`.
- На беті: міграції через psql + запис у `schema_migrations` (відома пастка з чужою версією), ніколи `db reset`. На прод — лише в релізі за словом власника.

## Ризики

| Ризик | Як закриваємо |
|---|---|
| Похідна синхронізація показу ламає фінанси v2 | SQL-тест: суми до й після однакові, групування за новим соцом, `transfer_events` не з'явились |
| Зіткнення `agent_id` при показі | `AGENT_ID_CONFLICT` до запису; діалог показує, які РК перейменувати |
| Фізика на 200–300 РК | Профіль у пісочниці до порту; просторова сітка для зіткнень у `map.js`; заморожування невидимих соців |
| Взаємоблокування з функціями 038 | Єдиний порядок блокувань; SQL-тест конкурентних пар |
| Прибирання вкладень вимкнулось | R14, тести після міграції |
| Розбіжність пісочниці й продукту | `sandbox-mapping.md`; фікстура пісочниці = тест shared |

## Complexity Tracking

Порушень конституції нема. Складність, яку свідомо беремо:

| Що | Навіщо | Простіша альтернатива й чому ні |
|---|---|---|
| Похідний `account_id` РК у БМ | Карта, таблиця й фінанси показують те саме | БМ лише візуально в іншому соці — таблиця й карта розходяться |
| Складений відкладений FK «показ ∈ доступ» | Інваріант у схемі, а не в пам'яті кожної функції | Перевірка в кожній функції — легко забути |
| Canvas замість DOM | SC-005 і погоджена фізика | DOM/SVG із сотнями анімованих вузлів не тримає 60 кадрів на M1 |
