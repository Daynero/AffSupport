# Tasks: Соц → БМ → РК — ієрархія й карта бульбашок

**Input**: [plan.md](plan.md), [spec.md](spec.md), [research.md](research.md), [data-model.md](data-model.md), [contracts/](contracts/), [quickstart.md](quickstart.md)

**Коли**: лише **після релізу 1.8.2**, від тодішньої голови `future/after-1.8`. Етап 1 (пісочниця) іде окремо командою 083 і в цей список не входить, крім T001.

**Тести**: обов'язкові. Конституція вимагає тестів меж, прав і аналітики; SQL-тести — для кожного інваріанту.

## Format: `[ID] [P?] [Story] Опис`

- **[P]** — можна паралельно (інші файли, нема залежності від незавершених задач).
- **[Story]** — US1…US7 зі спеки.
- Важкі запуски (tsc, vitest, supabase test, build) — лише через `/Volumes/LaCie/DevData/Soty/perf-team/heavy.sh` і при load ≤ 8. Vitest — одним воркером.

---

## Phase 1: Setup

- [ ] T001 Звірити пісочницю з продуктом: `sandbox/CONTRACT.md` проти [contracts/sandbox-mapping.md](contracts/sandbox-mapping.md); розбіжності закрити правкою одного з двох документів
- [ ] T002 Зафіксувати голову `supabase/migrations/` і вільні timestamp для міграцій A–D; записати їх у [contracts/db-schema.md](contracts/db-schema.md)
- [ ] T003 [P] Перелік усіх функцій 038/027, що змінюють `team_account_agents.account_id` чи створюють РК (`grep` по `supabase/migrations/`), — у `specs/083-social-bm-rk-map/mutators.md`; це вхід для тестів I-2 і порядку блокувань
- [ ] T004 [P] Профіль `sandbox/map.js` на 300 РК у Chrome (кадр p95, найдовший кадр); результат — у `specs/083-social-bm-rk-map/perf-baseline.md`

---

## Phase 2: Foundational (блокує всі історії)

**Мета**: схема, типи, читання. Користувач нічого не бачить.

- [ ] T005 Міграція A `supabase/migrations/<ts>_account_bm_structure.sql`: колонки соца й РК, `team_account_bms`, `team_account_bm_access`, FK I-1, тригери I-2, журнали, розширення областей порядку й `content_revisions`, RLS, `revoke all`, тригери `task_cleanup_reference_fence`, assert SC-001 (data-model, db-schema A)
- [ ] T006 Міграція B `supabase/migrations/<ts>_account_purchases.sql`: магазини, типи, покупки, елементи, тригер осиротілої покупки, RLS, тригери прибирання (db-schema B)
- [ ] T007 [P] SQL-тест `supabase/tests/database/account-bm-structure.test.sql`: I-1, I-2, FK, унікальності, RLS для не учасника й `view`
- [ ] T008 [P] SQL-тест `supabase/tests/database/account-bm-migration.test.sql`: SC-001 і `private.task_cleanup_coverage_verified()` = true
- [ ] T009 [P] Типи, парсери, закриті списки `packages/shared/src/team/account-structure.ts`: БМ, доступ, позначка, селфі, історія; `teamAccountAgentState`, `teamAccountAgentMismatch`, `teamAccountBmReserve`, `teamAccountBmReach`
- [ ] T010 [P] Тест `tests/account-structure.test.ts`: парсери (невідоме поле, невідомий код → `UNKNOWN`), пріоритет станів FR-012, резерв і «доступ через» на сітці з пісочниці
- [ ] T011 Нові коди `BM_NOT_FOUND`, `BM_ID_TAKEN`, `BM_ACCESS_LAST`, `BM_DISPLAY_NOT_ACCESS` у `packages/shared/src/team/analytics.ts` (`ACCOUNT_ANALYTICS_CODES`) і мапа кодів у `apps/web/src/api/team.ts`
- [ ] T012 Міграція D, частина 1: `get_team_accounts_overview` віддає БМ, доступи, `bm_id`, позначки, стан соца (rpc.md «Читання»); старий парсер не ламається
- [ ] T013 Розширити `packages/shared/src/team/account-overview.ts` і `apps/web/src/team/accounts/useAccounts.ts`: БМ у тому самому знімку, сигнал `structure` інвалідує його через `useTeamRealtime`
- [ ] T014 [P] Аліаси карти в `apps/web/src/styles/tokens.css` (`--map-*` → наявні ролі, R17); `scripts/check-design-tokens.mjs` і `scripts/verify-styles.mjs` проходять

**Checkpoint**: схема на місці, overview віддає порожні БМ, жодних змін у вигляді.

---

## Phase 3: US1 — БМ як рівень між соцом і РК (P1) 🎯 MVP

**Мета**: створити БМ, розкласти РК, побачити групи в таблиці.

**Independent Test**: соц із 5 РК → 2 БМ, 4 РК у БМ, 1 прямо в соці; оновити, другий сеанс; фінанси й запуски без змін.

### Тести

- [ ] T015 [P] [US1] SQL `supabase/tests/database/account-bm-crud.test.sql`: створити, змінити, видалити (РК → прямо в соц, кінець області), `move_team_account_agent_bm` у межах соца, `BM_ID_TAKEN` без регістру й між соцами, назва `null`, `ACCOUNT_SCOPE_CHANGED` для іншого соца, `VERSION_CONFLICT` на другий конкурентний перенос
- [ ] T016 [P] [US1] `tests/account-bm-table.test.tsx`: групи БМ у таблиці, РК без БМ над БМ, лічильники в заголовку, згортання, учасник `view` без дій

### Реалізація

- [ ] T017 [US1] Міграція C: `create_/update_/delete_team_account_bm`, `move_team_account_agent_bm` у конверті 038 (rpc.md)
- [ ] T018 [US1] Міграція D, частина 2: `reorder_team_accounts` для областей `'bms'` і `'bm_agents'`; `add_team_account_agent` з `p_bm_id`; `move_team_account_agent` знімає `bm_id` або кладе в цільовий БМ
- [ ] T019 [P] [US1] Обгортки RPC у `apps/web/src/api/team.ts`
- [ ] T020 [US1] `apps/web/src/team/accounts/BmGroup.tsx` і правка `AccountGroup.tsx`: заголовок БМ (назва, «N РК · M запущено»), згортання, утримання 500 мс для порядку
- [ ] T021 [US1] `agentActions.tsx`: «Перемістити до БМ…» (діалог вибору БМ того ж соца або «прямо в соц»)
- [ ] T022 [US1] Діалоги створення, зміни й видалення БМ: ID БМ — перше й обов'язкове поле, назва необов'язкова; `BM_ID_TAKEN` — помилка під полем ID з соцом наявного БМ; видалення — з кількістю РК
- [ ] T023 [P] [US1] Тексти `apps/web/src/locales/uk.ts`, `en.ts`
- [ ] T024 [US1] Події `bm_edit`, `agent_place` (шлях `menu`) у `apps/web/src/team/accounts/analytics.ts`

**Checkpoint**: US1 працює в таблиці без карти — можна викласти як MVP.

---

## Phase 4: US3 — стан РК і швидке позначення (P1)

**Independent Test**: позначити РК вимкненим з таблиці (а після фази 5 — з карти), перевірити в другому сеансі, зняти.

- [ ] T087 [P] [US3] Інвентар: `StatusMark` у `apps/web/src/components/ui/` — значок стану РК (запущений, вільний, вимкнений, неактивний, в архіві, розбіжність, селфі): форма + колір з ролей + доступна назва; контракт `specs/024-heroui-workspace/contracts/components.md`, `/design`, `tests/design-components.test.tsx` ([ui-mapping.md](contracts/ui-mapping.md) П2). Блокує T028, T030, T039
- [ ] T085 [P] [US3] Інвентар: `SidePane` — немодальна бокова панель (над правим краєм вмісту, не блокує його; закриття Escape і `X`; фокус повертається на тригер); контракт, `/design`, тест ([ui-mapping.md](contracts/ui-mapping.md) П1). Провідник на неї не переводимо в 083. Блокує T029, T040
- [ ] T086 [P] [US3] Інвентар: `Drawer side="bottom"` — нижній аркуш для телефона в тому самому стеку шарів; `SidePane` на вузькому екрані стає ним (П1)
- [ ] T025 [P] [US3] SQL `supabase/tests/database/account-agent-mark.test.sql`: переходи, `noop`, журнал, CAS, архівний РК
- [ ] T026 [US3] Міграція C: `set_team_account_agent_mark`; `get_team_account_structure_history` (стрічка з позначок і структури)
- [ ] T027 [US3] `dialogs/MarkAgentDialog.tsx` і дія в рядку РК: одна дія, причина зі списку + текст
- [ ] T028 [US3] Значок стану й розбіжність «вимкнений, але має запуск» у `AgentRow.tsx`; зведення станів у `BmGroup.tsx` (FR-015)
- [ ] T029 [US3] `panels/AgentPanel.tsx` + `panels/StructureHistory.tsx`: історія позначок з автором і часом
- [ ] T030 [US3] Фільтр статусу 038 знає `disabled` / `inactive` (`accountFilters.ts`)
- [ ] T031 [US3] Події `agent_mark` (з `mismatch_shown`)

---

## Phase 5: US2 — карта бульбашок (P1)

**Independent Test**: 3 соци / 8 БМ / 60 РК на 1440×800 — за ≤10 с знайти вимкнені РК і їхні БМ.

### Тести

- [ ] T032 [P] [US2] `tests/account-map-tree.test.tsx`: доступне дерево (стрілки, Enter, Escape, тексти читача «РК …, стан, БМ …»)
- [ ] T033 [P] [US2] `tests/account-map-theme.test.ts`: `mapTheme.ts` бере лише CSS-змінні; у `map.js` нема сирих кольорів
- [ ] T034 [US2] Браузерна перевірка `scripts/check-accounts-map.mjs` (Playwright-драйвер): 200 РК в одному соці, p95 кадру, жоден > 50 мс (SC-005); 1440×800 і 390×844

### Реалізація

- [ ] T088 [P] [US2] Інвентар: `Tooltip` з віртуальним якорем (`anchorRect`) для точки на canvas; той самий вигляд, затримка й шар, що в `HintLayer` (П3). Блокує T037
- [ ] T089 [P] [US2] Інвентар: `Tree` повідомляє активний вузол (`onActiveChange`), щоб кільце фокуса на canvas ішло за деревом (П4). Блокує T037
- [ ] T105 [P] [US2] Інвентар: `CopyButton` (П5) на `copyText`, перенесеному з `two-factor/clipboard.ts` у `lib/clipboard.ts`; `/design` і `tests/design-components.test.tsx`. Блокує панель БМ (T040), L3 карти (T091), T098, T101
- [ ] T035 [US2] Порт `sandbox/map.js` → `apps/web/src/team/accounts/map/map.js` (фізика, малювання, жести без змін; вхід — знімок `useAccounts`, вихід — події `select`, `drop`, `hover`)
- [ ] T036 [US2] `map/mapTheme.ts`: токени → кольори canvas (аліаси `--map-*` з [ui-mapping.md](contracts/ui-mapping.md) §8), шрифт із `--text-caption`/`--text-label`, оновлення при зміні теми (`useTheme`); «Зменшити рух»; токен `--motion-map-grab`
- [ ] T037 [US2] `map/AccountMap.tsx`: острів React, canvas `aria-hidden`, дерево `role="tree"`, клік лише вибирає (без автонаближення, без шляху над картою); рух за порожнє місце, масштаб колесом і щипком у межах; карта на все вікно під фільтрами, масштаб бульбашок під екран (FR-019а)
- [ ] T038 [US2] Перемикач «Таблиця / Карта» в `AccountSpace.tsx`; вибір зберігається для учасника; фільтри, пошук і період спільні (тьмяніння на карті)
- [ ] T039 [US2] `map/MapLegend.tsx`: легенда станів (форма + колір), завжди доступна
- [ ] T040 [US2] Панелі `SocialPanel.tsx`, `BmPanel.tsx` (клік по бульбашці) поруч з `AgentPanel.tsx`; ті самі дії, що в рядку таблиці
- [ ] T041 [US2] Вузький екран: ті самі рівні LOD, рух і масштаб пальцями; «не завантажено» з повтором замість нуля
- [ ] T042 [US2] Події `view_mode`, `map_render`
- [ ] T090 [US2] `map/MapControls.tsx`: `Toolbar` + `IconButton` «Наблизити» / «Віддалити» / «Показати все», клавіші «+», «−», «0», межі масштабу (FR-007, ui-mapping §8)
- [ ] T091 [US2] LOD у порті `map.js`: рівні L0–L3 за радіусом бульбашки на екрані для РК, БМ і соца; копіювання ID на L3; значок стану на кожному рівні (FR-007а). Тест `tests/account-map-lod.test.ts`: рівень за радіусом, межі масштабу, клік не рухає камеру
- [ ] T092 [P] [US2] Короткий ID — 3 останні цифри — одна функція в `packages/shared/src/team/account-structure.ts`; таблиця, карта, тости й підпис БМ без назви беруть її (FR-007б)

---

## Phase 6: US4 — перетягування (P2)

**Independent Test**: РК з БМ «А» в «Б»; Escape на другому; РК у БМ іншого соца.

- [ ] T043 [P] [US4] `tests/account-map-drag.test.ts`: машина станів перетягування; Escape / втрата захоплення / поза соцом нічого не пишуть; невдача повертає бульбашку
- [ ] T044 [US4] Перетягування РК на карті → `move_team_account_agent_bm`; ціль в іншому соці → наявний діалог переносу 038 (`finance/MoveAgentDialog.tsx`) з цільовим БМ
- [ ] T045 [US4] Клавіатурний перенос (дерево: вибрати РК, «перемістити», стрілками ціль, Enter)
- [ ] T046 [US4] Міграція C: `transfer_team_account_bm` (резерв перетягом = наявна `add_team_account_bm_access`, без зміни показу)
- [ ] T047 [US4] `dialogs/BmDropDialog.tsx`: БМ на соц без доступу → «Додати резервний доступ / Перенести / Скасувати»; на соц із доступом — «Перенести / Скасувати». «Перенести» скрізь: показ у цілі, соц-джерело втрачає доступ, інші доступи без змін; «Додати резервний доступ» показ не змінює
- [ ] T048 [US4] Міграція D, частина 3: `get_team_account_archive_preflight` і `set_team_account_archived` з БМ (переїзд показу, `movedBms`, undo повертає показ; необов'язкові цілі переїзду)
- [ ] T049 [P] [US4] SQL `supabase/tests/database/account-bm-archive.test.sql` і `account-bm-locking.test.sql`
- [ ] T050 [US4] `AccountArchiveDrawer.tsx` і підтвердження архіву: «1 БМ, 12 РК, з них 7 запущено», виділені запуски, куди переїде кожен БМ, чужі БМ без доступу, «Спершу зберегти БМ…»
- [ ] T051 [US4] Історія розміщення РК у панелі (`agent_moved`)
- [ ] T052 [US4] Події `agent_place` (повний flow), `bm_transfer`, `lifecycle` з `account_archive_choice`

---

## Phase 7: US5 — резервний доступ і селфі (P2)

**Independent Test**: додати резервний соц до БМ; основний «на селфі»; «доступ через …» / «немає доступу»; перенести показ.

- [ ] T053 [P] [US5] SQL `supabase/tests/database/account-bm-display.test.sql`: один `display_moved`, нуль `team_agent_transfer_events`, суми незмінні, фінанси v2 під новим соцом, `AGENT_ID_CONFLICT` нічого не пише
- [ ] T054 [US5] Міграція C: `add_/remove_team_account_bm_access`, `set_team_account_bm_display` з `private.team_bm_sync_agent_social`, `set_team_account_access_state`
- [ ] T055 [US5] `panels/BmAccessSection.tsx`: «Доступ до БМ» — «Основний соц» і «Резерв», «Зробити основним», «×» з тостом «Скасувати», «Додати резервний доступ», попередження «без резерву»
- [ ] T056 [US5] Двійники з ключем і медові нитки на карті; клік по двійнику відкриває БМ; двійник не тягнеться
- [ ] T057 [US5] Селфі: дія в панелі соца; червоний пунктир; «доступ через …» / «немає доступу»; двійник «вхід тут»; кнопка «Зробити основним Соц …»
- [ ] T058 [US5] Панель соца: «БМ, показані тут» з резервом і «Резервний доступ до»; таблиця: «доступ також у …», «без резервного соца», рядок «Резервний доступ: …»
- [ ] T059 [US5] Перемикач «Резервні доступи» — ховає двійники й нитки в обох виглядах
- [ ] T060 [US5] Діалог `AGENT_ID_CONFLICT`: які РК заважають показу
- [ ] T061 [US5] Події `bm_access`, `selfie`

---

## Phase 8: US6 — покупка (P3)

**Independent Test**: покупка БМ і партія на два РК; РК без покупки працюють як раніше.

- [ ] T062 [P] [US6] SQL `supabase/tests/database/account-purchases.test.sql`: гейт ціни (тариф без `finance`), партія, перехід елемента в іншу покупку, осиротіла покупка, каскад
- [ ] T063 [P] [US6] `packages/shared/src/team/account-purchases.ts` + `tests/account-purchases.test.ts`: парсери, частка партії (сума = ціна)
- [ ] T064 [US6] Міграція C (поля «Замовлення», `sellerDataLength`, `sellerDataVisible`): `get_team_account_purchases`, `upsert_team_account_purchase`, `remove_team_account_purchase_item`, `ensure_team_account_shop`, `ensure_team_account_purchase_type`
- [ ] T065 [US6] `useAccountPurchases.ts` і `panels/PurchaseCard.tsx`: розгортна картка в панелях соца, БМ, РК; жодне поле не обов'язкове; магазин і тип одним рядком; партія (вибір кількох елементів)
- [ ] T066 [US6] Приховування ціни без гейту фінансів (`priceVisible`)
- [ ] T067 [US6] Точка входу для сканера 084: `upsert_team_account_purchase` з `source = 'scanner'`; «що куплено» → «Тип покупки»; «Дані від продавця» сканер не пише (контракт для спеки 084, Q1)
- [ ] T068 [US6] Подія `purchase` (лише назви полів)
- [ ] T093 [US6] Міграція B: `team_account_purchase_seller_data`, `team_account_seller_data_reads`, RLS, `revoke`, ретенція журналу; RPC `check_team_account_seller_data_access`; поле «Замовлення» (`order_ref` 1–500) замість `url` + `order_ref` (data-model, db-schema)
- [ ] T094 [US6] Edge Function `supabase/functions/account-seller-data`: `read`, `append`, `replace`; AES-256-GCM, AAD, `SELLER_DATA_KEYS` з версіями; `no-store`; без журналювання тіл (R21). Секрет ставить власник
- [ ] T095 [P] [US6] `supabase/tests/database/account-seller-data.test.sql` і тест функції: гейт (view, edit без `finance`, не учасник — відмова), каскад, AAD не дає перенести шифротекст, нема тексту в `analytics_events` і історії
- [ ] T096 [P] [US6] `packages/shared/src/team/seller-data-extract.ts` + `tests/seller-data-extract.test.ts`: txt (UTF-8, windows-1251), docx (ZIP + `deflate-raw`), межі 5 МБ і 20 000 символів (R22)
- [ ] T097 [US6] PDF: `pdfjs-dist` окремим лінивим чанком; перевірка бюджету вебу (основні чанки не ростуть)
- [ ] T098 [US6] `panels/SellerDataSection.tsx` у `PurchaseCard`: згорнуто за замовчуванням («N символів»), читання лише при розгортанні, без кешу на пристрої; зона для файлів і вставки; `CopyButton`; розділу нема без гейту (FR-023б)
- [ ] T099 [US6] Тест приватності `tests/seller-data-privacy.test.ts`: текст не потрапляє в події аналітики, `console`, звіти про помилки, інструменти помічника (R20), експорт і стан React Query, що зберігається

---

## Phase 9: US7 — режим «Аналітика» (P3)

**Independent Test**: 3 магазини, 30 РК з покупками й фінансами — кожна з A1–A8 перевіряється вручну.

- [ ] T069 [P] [US7] Фікстура з пісочниці (демо-дані + очікувані відповіді) → `tests/fixtures/account-insights.json`
- [ ] T070 [P] [US7] `packages/shared/src/team/account-insights.ts` + `tests/account-insights.test.ts`: A1–A8, «не враховано» за причинами, валюти окремо, «приблизно» без покупки (SC-008)
- [ ] T071 [US7] Міграція C: `get_team_account_insight_facts` (гейт фінансів; спенд у періоді й за все життя; баланс на день бану — останній рядок `balance` ≤ дня, очищений `null` = невідомо, R24; перша позначка бан) + `account-insight-facts.test.sql`
- [ ] T072 [US7] Режим карти «Стан / Аналітика»: розмір = міра, число на бульбашці, тьмяніння без даних (FR-019, US7-1/3)
- [ ] T073 [US7] `map/MapInsightPanel.tsx`: питання A1–A8, зведення за магазином / типом / партією, клік підсвічує бульбашки, період і «за все життя»
- [ ] T074 [US7] A3 у стані РК: «можна вимагати заміну · лишилось N днів» з посиланням на покупку
- [ ] T075 [US7] Подія `insight`

---

## Phase 10: US8 — розбір даних від продавця (P3, наступна фаза)

**Independent Test**: три типові файли й скрін продавця → ID БМ, інвайт, пошта, термін знайдені; копіюються; ID БМ підставляється у форму БМ.

- [ ] T100 [P] [US8] `packages/shared/src/team/seller-data.ts` + `tests/seller-data.test.ts`: ID БМ, інвайт, пошта, термін інвайту; кілька кандидатів; анонімізовані зразки в `tests/fixtures/seller-data/` (R23)
- [ ] T101 [US8] Поля над текстом у `SellerDataSection.tsx`: «ID БМ», «Інвайт», «Пошта», «Інвайт до» з `CopyButton`; стан «минув» — форма + колір
- [ ] T102 [US8] «Підставити в БМ»: форма нового БМ або зміни БМ покупки з ID; `BM_ID_TAKEN` — помилка поля
- [ ] T103 [US8] OCR скрінів на пристрої: `tesseract.js` лінивим чанком, ukr+rus+eng; зображення не відправляється (FR-030)
- [ ] T104 [US8] Старий .doc на пристрої або помилка формату (FR-030)

---

## Phase 11: Polish & інтеграція

- [ ] T076 [P] Значення `account_action` і властивостей 083 у SQL-гарді аналітики (нова міграція поруч із `20261202141000_account_analytics_guard.sql`) і в `scripts/analytics/accounts.ts`
- [ ] T077 [P] `tests/account-analytics-privacy.test.ts`: у подіях нема назв, ID, сум, посилань, текстів причин
- [ ] T078 [P] Подія `structure_migration` (SC-001) — одноразово на простір
- [ ] T079 Функції видалення 038 (`20261207093000_accounts_destructive_delete.sql`) знають про БМ і чистять журнали (data-model «Видалення соца назавжди»)
- [ ] T080 Тести прибирання вкладень (`acceptance-clock-deadlines`, `catalog-video-restitch-alias`, `restitch-selection-storage-sql`) — під замком
- [ ] T081 Доступність: SC-006 — усі US1–US7 лише клавіатурою; контраст станів в обох темах
- [ ] T082 `npm run verify` під замком `heavy.sh`
- [ ] T083 Бета: міграції через psql + `schema_migrations` (не `migration up`, не `db reset`); клік-тест [quickstart.md](quickstart.md) розділ 4 на 1440×800 і 390×844 у просторі Goor
- [ ] T084 Оновити `docs/DESIGN.md` (карта як вигляд розділу «Аккаунти») і `/design` (легенда станів)

---

## Dependencies & Execution Order

```
Setup (T001–T004)
  └─▶ Foundational (T005–T014)
        ├─▶ US1 (T015–T024)  🎯 MVP
        │     └─▶ US3 (T085–T087, T025–T031)
        │           └─▶ US2 карта (T088, T089, T105, T032–T042, T090–T092)
        │                 ├─▶ US4 (T043–T052)
        │                 └─▶ US5 (T053–T061)   ← US4 T046/T048 раніше, якщо обидві в роботі
        └─▶ US6 (T062–T068, T093–T099)  ← паралельно з US1–US5 (інші файли), панелі — після T040, T098 — після T105
              ├─▶ US7 (T069–T075) ← також після US2 (режим карти)
              └─▶ US8 (T100–T104) ← наступна фаза
Polish (T076–T084) — після потрібних історій
```

- Міграції C і D — одна послідовна черга: кожна історія додає свої функції в нову міграцію, не правлячи попередні вже застосовані.
- `useAccounts.ts`, `apps/web/src/api/team.ts`, `AccountSpace.tsx` — спільні; зміни в них послідовні.
- [P] у межах фази — різні файли.
- Нові компоненти інвентаря (T085–T089, T105) — перед екранами, що їх беруть. Кожен проходить `tests/design-components.test.tsx` і `/design` до першого використання.

## Parallel Example: Foundational

```
T007 account-bm-structure.test.sql
T008 account-bm-migration.test.sql
T009 account-structure.ts
T010 account-structure.test.ts
T014 tokens.css (аліаси)
```

## Implementation Strategy

1. **MVP** = Setup + Foundational + US1. Викласти на next, коли власник скаже; користувач бачить БМ у таблиці.
2. **Друга поставка** = US3 + US2: стани й карта.
3. **Третя** = US4 + US5: перетягування, резерв, селфі, архів із переліком.
4. **Четверта** = US6 + US7: покупка й аналітика.

Кожна поставка проходить бету й клік-тест до next. Promote — лише словом власника.
