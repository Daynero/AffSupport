# Tasks: Soty без агента

**Input**: `specs/077-soty-without-agent/` (spec.md, plan.md, research.md, data-model.md, contracts/agent-lock.md, quickstart.md)

**Tests**: так — чисті функції й реєстр покриваються vitest; поверхні — наявними тестами + прохід на беті.

## Format: `[ID] [P?] [Story] Description`

Шляхи — від кореня репозиторію. `W/` = `apps/web/src/`.

## Phase 1: Setup

- [x] T001 Воркдерево `AffSupport-077`, гілка `077-soty-without-agent` від `079-universal-launches`, клон `node_modules`
- [ ] T002 Перевірити відкриті питання дослідження в коді: R5 (як стітчер і лендинги проходять `pairing_required`), R7 (де є preflight з `backgroundExecutor`), R8 (наявне визначення платформи) — дописати висновки в `research.md`

## Phase 2: Foundational (блокує всі історії)

- [ ] T003 Чиста `agentMode()` + `useAgentMode()` + `canInstallAgentHere()` у `W/lib/agent-mode.ts` (FR-001, FR-004, FR-007)
- [ ] T004 [P] Тест режимів і утримання режиму під час `connecting` у `tests/agent-mode.test.ts`
- [ ] T005 [P] `MenuItem.locked` у `W/components/ui/Overlay.tsx` (позначка замка, натискний, причина) + сторінка `/design` (FR-029)
- [ ] T006 [P] `Button` `locked` у `W/components/ui/Button.tsx` + сторінка `/design` (FR-029)
- [ ] T007 `LocalAppDialog`: рядок `subject`, без кнопок встановлення на телефоні, у `W/components/LocalAppDialog.tsx` (FR-010, FR-007)
- [ ] T008 `AgentLockProvider` + `useAgentLock()` у `W/agent-lock/AgentLockProvider.tsx`, підключити в `W/ProtectedSoty.tsx`; закриття пояснення, коли агент з'явився (FR-010)
- [ ] T009 [P] `AgentLockedState` у `W/agent-lock/AgentLockedState.tsx` на `EmptyState` (FR-015, FR-018)
- [ ] T010 [P] Тексти замка в `W/locales/uk.ts`, `ru.ts`, `en.ts` (FR-030)
- [ ] T011 Тест `useAgentLock` і пояснення в `tests/agent-lock.test.tsx`

**Checkpoint**: режим і замок є; жодна поверхня ще не змінена.

## Phase 3: US2 — простір без агента виглядає справним (P1) 🎯

**Independent Test**: без агента шапка простору без тону «увага», стан «Усе працює», чип не зникає при перепідключенні.

- [ ] T012 [US2] `AgentLinkChip`: режим `none` → нейтральний чип «Без Soty на комп'ютері», натискання → `explain`; `lost` → попередження; чип лишається під час спроби, у `W/team/workspace/AgentLinkChip.tsx` (FR-002, FR-004)
- [ ] T013 [US2] `agentTone`: `none` → `ok`, тримає режим під час `connecting`, у `W/team/workspace/useSpaceHealth.ts`; рядок агента в `W/team/workspace/SpaceHealth.tsx` нейтральний (FR-003)
- [ ] T014 [US2] `ConnectionBadge` у `W/App.tsx`: `none` → нейтральний клас з наявних токенів, без червоного (FR-002)
- [ ] T015 [P] [US2] Оновити тести чипа й стану простору в `tests/` під нові режими

## Phase 4: US3 — замкнена дія каже, чого бракує (P1)

**Independent Test**: без агента жодна дія реєстру не падає після натискання через агента.

- [ ] T016 [US3] `browserDownloadVerdict()` у `W/team/materials/download-material.ts` — чисте рішення «браузер подужає» для Drive і R2 (FR-012)
- [ ] T017 [US3] Реєстр `W/team/materials/actions.ts`: `storageBackend` у `ActionContext`; `download`/`downloadWithMetadata` через вердикт з причиною `AGENT_REQUIRED_FOR_SIZE`; `regeneratePreview` → `needsAgent`; хелпер `isAgentLock(reason)` (FR-008, FR-012)
- [ ] T018 [P] [US3] Тест реєстру: виконавець кожної з 31 дії, вердикт скачування, у `tests/material-actions-agent.test.ts`
- [ ] T019 [US3] `W/team/materials/MaterialActionMenu.tsx` + `useMaterialActionList.ts`: замок агента → `locked`, вибір → `explain`; решта причин → `disabled` (FR-009, FR-010, FR-017)
- [ ] T020 [US3] Передати `storageBackend` у всі місця, що збирають `ActionContext` (`RowActions.tsx`, `PaneActions.tsx`, `UpdaterRowActions.tsx`, завдання, пошук)
- [ ] T021 [US3] `W/team/explorer/ExplorerSelection.tsx`: справжній `agentAvailability`; дії агента — кнопки `locked`; прибрати власний діалог на користь `useAgentLock` (FR-009, FR-011)
- [ ] T022 [US3] `W/team/explorer/useSelectionDownload.ts`: підрахунок до старту («N з M можна скачати тут»), запуск лише тих, що пройдуть; текст про 32 МБ лише для Drive (FR-013, FR-014)
- [ ] T023 [US3] `W/team/preview/MaterialPreview.tsx`: архів і лендинг без агента → `AgentLockedState` одразу, з пропозицією скачати (FR-015)
- [ ] T024 [US3] `W/team/explorer/useAgentQueue.ts`: перевірка агента до `teamApi.startProcess`; `TeamCompressorDialog` і `TaskAttachmentTile` — той самий замок (FR-016)
- [ ] T025 [P] [US3] Оновити тести меню, панелі виділення й черги в `tests/`

## Phase 5: US4 — інструмент чесно каже, що він локальний (P1)

**Independent Test**: п'ять інструментів агента без агента — один порожній стан; 2FA працює.

- [ ] T026 [US4] `W/components/ToolSetupState.tsx`: речення про інструмент, без авто-діалогу, кнопка відкриває пояснення (FR-018, FR-019)
- [ ] T027 [US4] `W/ProtectedSoty.tsx` `ToolRoute`: одна гілка для `runtime: 'agent'` (з урахуванням висновку T002 про `pairing_required`); прибрати `Onboarding` зі сторінок лендингів і транскрибації як перший екран (FR-018, FR-021, FR-022)
- [ ] T028 [US4] Галерея лендингів: без агента порожній стан замість спінера, у `W/landing-preview/LandingPreviewPage.tsx`
- [ ] T029 [US4] `W/HomePage.tsx`: плитка інструмента агента веде на сторінку й має позначку замка; 2FA без позначки (FR-020, FR-021)
- [ ] T030 [P] [US4] Оновити тести маршруту інструментів і плиток у `tests/`

## Phase 6: US1 — вхід без вимоги встановити (P1)

**Independent Test**: новий профіль без агента — головна без панелі встановлення.

- [ ] T031 [US1] `W/HomePage.tsx`: панель `Onboarding` лише після початку встановлення або для станів, де людина має діяти; інакше рядок-запрошення на `Alert` з «Встановити» / «Не зараз» (FR-005, FR-006)
- [ ] T032 [US1] Пам'ять закриття запрошення (`soty.agentInvite.dismissed`), без запрошення на телефоні; рядок стану головної нейтральний (FR-006, FR-007, FR-002)
- [ ] T033 [P] [US1] Тест головної без агента в `tests/`

## Phase 7: US6 — фонова робота (P2)

**Independent Test**: без агента й без комп'ютера фонової роботи старт з перезашивкою замкнено до натискання.

- [ ] T034 [US6] Спільний хук `useBackgroundExecutor(teamId)` на наявному preflight (висновок T002) у `W/team/` (FR-025)
- [ ] T035 [US6] Швидкі каталоги: «Перезашити» — перевірка до старту, замок або «Виконає комп'ютер із фоновою роботою», у `W/team/product-catalog/QuickCatalogs.tsx` (FR-025, FR-026)
- [ ] T036 [US6] Запуски з перезашитими варіаціями: та сама перевірка у формі, у `W/team/launches/` (FR-025, FR-026)
- [ ] T037 [P] [US6] Тести обох форм у `tests/`

## Phase 8: US5 — прев'ю без агента (P2)

**Independent Test**: без агента папка з відео показує прев'ю або чесний напис.

- [ ] T038 [US5] Відтворити скаргу власника на беті без агента; записати причину в `research.md` (R6)
- [ ] T039 [US5] `W/team/explorer/usePosterFrames.ts`: без агента браузер добудовує прев'ю R2-файлів, які вміє декодувати (один одночасно, видимі плитки), кодом `W/team/storage/spaceDerivatives.ts` (FR-023)
- [ ] T040 [US5] `W/team/explorer/ContentGrid.tsx` і `PreviewPane.tsx`: «Прев'ю зробить Soty на комп'ютері» там, де може лише агент (FR-024)
- [ ] T041 [P] [US5] Тест вибору «браузер / лише агент» у `tests/`

## Phase 9: US7 + полірування

- [ ] T042 [P] [US7] `W/team/explorer/useExplorerUploads.ts`: `<input webkitdirectory>` там, де немає `showDirectoryPicker` (FR-027)
- [ ] T043 [US7] Перелік замкненого в поясненні чипа — з реєстру дій та інструментів (FR-028)
- [ ] T044 Прохід `quickstart.md` на беті без агента й з агентом; знімки до/після (SC-001…SC-006, FR-031)
- [ ] T045 Гейти: format, lint, типи, тести дизайн-системи, пов'язані тести (один воркер) (SC-007)
- [ ] T046 Оновити пам'ять і `research.md` підсумком; запушити гілку

## Dependencies

- Фаза 2 блокує все.
- US2, US3, US4, US1 незалежні між собою після фази 2. Порядок — за видимістю для власника: US2 → US3 → US4 → US1.
- US6 потребує замка (фаза 2) і T002.
- US5 незалежна; T038 передує T039.
- T020 після T017. T021–T022 після T016–T017. T027 після T026.

## MVP

Фази 1–6 (усі P1). Фази 7–9 — у тій самій поставці, якщо не знайдеться блокера.
