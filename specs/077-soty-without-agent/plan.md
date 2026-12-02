# Implementation Plan: Soty без агента

**Branch**: `077-soty-without-agent` | **Date**: 2026-12-02 | **Spec**: [spec.md](spec.md)

**Input**: `specs/077-soty-without-agent/spec.md`

## Summary

Відсутність агента стає режимом, а не помилкою. Веб отримує одне джерело «режиму агента», один замок для дій агента (меню, панель виділення, перегляд, старт фонової роботи), один порожній стан для інструментів агента і вхід без панелі встановлення. Поставка — лише `apps/web`: агент, `packages/shared`, edge-функції й міграції не змінюються.

## Technical Context

**Language/Version**: TypeScript 5, React 18 (функціональні компоненти)

**Primary Dependencies**: HeroUI v3 (React Aria + Tailwind v4) через `apps/web/src/components/ui/`; токени `apps/web/src/styles/tokens.css`

**Storage**: `localStorage` — один новий ключ (запрошення закрито). Серверних змін немає.

**Testing**: vitest у `tests/` (jsdom за докблоком), один воркер; ручний прохід на беті з `VITE_AGENT_URL` на мертвий порт

**Target Platform**: веб (Chrome, Safari, Firefox; настільні й мобільні)

**Project Type**: web application (монорепо: `apps/web`, `apps/agent`, `packages/shared`, `supabase/`)

**Performance Goals**: добудова прев'ю браузером — один файл одночасно, лише видимі плитки; жодного нового опитування

**Constraints**: поведінка з підключеним агентом не змінюється (FR-031); жодного значення поза токенами (FR-029); три мови (FR-030)

**Scale/Scope**: ~25 файлів вебу, 31 дія реєстру, 6 інструментів, 3 входи фонової роботи

## Constitution Check

| Принцип                           | Стан                                                                                                                                                             |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| I. Контракти на межі              | Нових меж немає. Режим агента — чиста функція від наявного `ConnectionState`. ✅                                                                                 |
| II. Одне джерело контракту релізу | `shared` і агент не чіпаємо; веб-поставка не несе невипущених змін агента. ✅                                                                                    |
| III. Безпека                      | Нових прав, токенів, маршрутів немає. ✅                                                                                                                         |
| IV. Процеси                       | Не стосується. ✅                                                                                                                                                |
| V. HTTP і помилки                 | Коди `AGENT_REQUIRED` / `AGENT_UPDATE_REQUIRED` лишаються; новий код причини `AGENT_REQUIRED_FOR_SIZE` — лише клієнтський, у реєстрі дій. ✅                     |
| VI. Фронтенд                      | Стан — через наявний `AgentContext` (ідіома контексту). Замок — через `components/ui/` і токени. Жодного нового опитування й жодного другого шляху до агента. ✅ |

Після проєктування (фаза 1) перевірено повторно: порушень немає, таблиця складності порожня.

## Project Structure

### Documentation (this feature)

```text
specs/077-soty-without-agent/
├── spec.md
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/agent-lock.md
└── tasks.md
```

### Source Code (repository root)

```text
apps/web/src/
├── lib/agent-mode.ts                 # NEW  чиста функція режиму + useAgentMode
├── agent-lock/                       # NEW  один замок на продукт
│   ├── AgentLockProvider.tsx         #      одне пояснення (LocalAppDialog) + useAgentLock
│   └── AgentLockedState.tsx          #      порожній стан «робить Soty на комп'ютері»
├── components/ui/Overlay.tsx         # MenuItem.locked
├── components/ui/Button.tsx          # Button locked
├── components/LocalAppDialog.tsx     # рядок «що саме замкнено», без встановлення на телефоні
├── components/ToolSetupState.tsx     # один стан для п'яти інструментів, без авто-діалогу
├── ProtectedSoty.tsx                 # ToolRoute: одна гілка для runtime 'agent'
├── HomePage.tsx                      # запрошення замість панелі; плитки ведуть на сторінку
├── App.tsx                           # ConnectionBadge: нейтральний тон
├── team/workspace/AgentLinkChip.tsx, useSpaceHealth.ts, SpaceHealth.tsx
├── team/materials/actions.ts, MaterialActionMenu.tsx, useMaterialActionList.ts, download-material.ts
├── team/explorer/ExplorerSelection.tsx, useSelectionDownload.ts, useAgentQueue.ts,
│   usePosterFrames.ts, ContentGrid.tsx, useExplorerUploads.ts, ExplorerShell.tsx
├── team/preview/MaterialPreview.tsx
├── team/launches/…, team/product-catalog/QuickCatalogs.tsx   # перевірка виконавця до старту
└── locales/{uk,ru,en}.ts
tests/
├── agent-mode.test.ts                # NEW
├── agent-lock.test.tsx               # NEW
├── material-actions-agent.test.ts    # NEW  реєстр: виконавець кожної дії
└── наявні тести чипа, стану простору, меню, інструментів — оновити
```

**Structure Decision**: усе в `apps/web/src`; нова тека `agent-lock/` тримає продуктову частину замка, інвентар `components/ui/` отримує лише дві ознаки (`locked`) без знання про агента.

## Фази поставки

1. **Основа**: режим агента, замок у `ui`, `AgentLockProvider`.
2. **US2**: чип, стан простору, значок шапки.
3. **US3**: реєстр дій, меню, панель виділення, скачування, перегляд, черга.
4. **US4**: інструменти й плитки.
5. **US1**: головна.
6. **US6**: фонова робота.
7. **US5**: прев'ю.
8. **US7 + полірування**: вибір папки, перелік у поясненні, прохід на беті, гейти.

## Complexity Tracking

Порушень немає.
